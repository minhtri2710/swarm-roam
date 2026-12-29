// Git for a swarm's worktrees, ported from pi-swarm: every command runs in the calling agent's environment, and nothing
// here touches the person's own checkout or branches.
import { scryptSync } from "node:crypto";
import { resolve } from "node:path/posix";
import { BACKGROUND_CONTEXT, type Context, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import type { Arrived, GitSettings, Push } from "../contract.ts";
import { named, quoted } from "./prompts.ts";
import { blanked } from "./secrets.ts";
import { onlyWith, type Shell, settingsOf, WATCHER } from "./shell.ts";

const GIT_TIMEOUT_S = 120;
const COPY_TIMEOUT_S = 600;
const OUTPUT_TAIL = 2_000;
/** What git said, on one line: it names files as an agent called them. */
const told = (all: string) => quoted(all.trim().slice(-OUTPUT_TAIL), OUTPUT_TAIL);

type Ran = { readonly code: number | null; readonly stdout: string; readonly all: string };

/** Runs a program without a shell. `code` is null when it was killed or timed out. */
async function run(
	env: ExecutionEnv,
	command: readonly string[],
	cwd: string,
	timeout: number,
	context: Context,
): Promise<Ran> {
	let stdout = "";
	let all = "";
	const result = await env.exec(
		command,
		{
			cwd,
			timeout,
			onOutput: (text, _context, { stream }) => {
				if (stream === "stdout") stdout += text;
				all += text;
			},
		},
		context,
	);
	if (context.abortSignal?.aborted) throw context.abortSignal.reason;
	if (!result.ok) return { code: null, stdout, all: `${all}\n[${result.error.message}]` };
	return { code: result.value.exitCode, stdout, all };
}

/** Begins the lock git puts on a worktree while a start makes it, which tells it from one someone else made there. */
const MAKING = "swarm start ";

/** Begins the name of a stage's repository. */
export const STAGE = "_stage-";
/** Has the id its stage's folder was named to the server with. */
export const ownerOf = (gitDir: string) => `${gitDir}/swarm-owner`;

/** A stage's run in a repository of its own. */
export type StageRun = {
	/** Before its folder is made; what it answers is called once that is gone. */
	readonly holds?: (folder: { id: string; path: string }) => Promise<() => Promise<unknown>>;
	/**
	 * Has `node_modules` copied in, and is told a hash of it before the commands begin (empty: there is none), and which
	 * others lie above the folder, where programs look too. Without this a stage with any of those doesn't run.
	 */
	readonly packages?: (hash: Promise<string>, above: readonly string[]) => unknown;
	/** Once all commands passed, while the folder is there. */
	readonly after?: (gitDir: string) => Promise<void>;
};

/** The check worktrees in use now, by this worker. */
const checking = new Set<string>();

/** Agents' folders and branches of swarm `swarm` carry the end of its id: the start of two made together is the same. */
export const shortId = (swarm: string) => swarm.slice(-8);

/**
 * An address as people read it: without its password, and for http without the user, which may be a token. Refuses one
 * that people, git and curl could read as different places.
 */
function readable(address: string): string {
	const url = /^([a-z][a-z\d+.-]*):\/\/([^/]*)(.*)$/is.exec(address);
	const [, scheme = "", authority = "", path = ""] = url ?? [];
	const http = /^https?$/i.test(scheme);
	const [user, host, more] = authority.split("@");
	if (
		/[\p{C}\p{Zl}\p{Zp}]/u.test(address) ||
		(url === null && /^[\w+.-]+::.*@/.test(address)) ||
		(url !== null && scheme.toLowerCase() !== "file" && /[^\x21-\x7e]|\\/.test(address)) ||
		/[?#]/.test(authority) ||
		(http && /[?#]/.test(path)) ||
		more !== undefined
	)
		throw new Error(
			"The address origin pushes to can't be shown so that a person sees where it goes: it has a ?, # or @ too many, or characters that mislead. Set a plain one with git remote set-url",
		);
	if (host === undefined) return address;
	return `${scheme}://${http ? "" : `${user!.split(":")[0]}@`}${host}${path}`;
}

/** Tells `address` from any other, with its sign-in, which can't be read from it. Slow, against guessing a password. */
const idOf = (address: string, sha: string) => scryptSync(address, sha, 16).toString("hex");

/** The person's settings a stage's git gets: to sign in, to reach a remote, and who they are. */
const NEEDED =
	/^(?:credential|url|http|ssh|user|author|committer|protocol|safe)\.|^core\.(?:sshcommand|askpass|gitproxy)$/i;

const SIGN_IN = /^(?:credential|http|ssh)\.|^core\.(?:sshcommand|askpass)$/i;

/** One setting as git reads it from a file. */
function setting([key, value]: Entry): string {
	const [first, last] = [key.indexOf("."), key.lastIndexOf(".")];
	const escaped = (text: string) => text.replace(/[\\"]/g, "\\$&");
	const section = `${key.slice(0, first)}${first === last ? "" : ` "${escaped(key.slice(first + 1, last))}"`}`;
	const text = value === undefined ? "" : ` = "${escaped(value).replaceAll("\n", "\\n")}"`;
	return `[${section}]\n\t${key.slice(last + 1)}${text}\n`;
}

/** One git setting as read. Without a value it is a switch that is on. */
type Entry = readonly [key: string, value: string | undefined];

const entryOf = (text: string): Entry => {
	const end = text.indexOf("\n");
	return end === -1 ? [text, undefined] : [text.slice(0, end), text.slice(end + 1)];
};

/** Whether a setting can send git to another place than its address says, or run a program. */
const isOdd = ([key, value]: Entry) =>
	/^core\.(?:sshcommand|gitproxy|askpass)$|^http\.(?:.*\.)?(?:proxy|curloptresolve|sslcainfo|sslcapath)$/i.test(key) ||
	(/^http\.(?:.*\.)?sslverify$/i.test(key) && /^(?:false|no|off|0*|)$/i.test(value ?? "true")) ||
	(/^credential\.(?:.*\.)?helper$/i.test(key) && /^\s*[!/~]/.test(value ?? ""));

/** Keys without the address in the middle, which can have a sign-in in it. */
const nameOf = (key: string) => `${key.slice(0, key.indexOf("."))}${key.slice(key.lastIndexOf("."))}`;

/** `entries` as they are kept: no value, only whether it is the same. */
function settingsId(entries: readonly Entry[], sha: string): GitSettings {
	const names = [...new Set(entries.map(([key]) => nameOf(key)))].sort();
	const id = (all: readonly Entry[]) => idOf(JSON.stringify(all.map(([key, value]) => [key, value ?? null])), sha);
	const odd = new Set(entries.filter(isOdd).map(([key]) => nameOf(key)));
	return {
		id: id(entries),
		keys: names.map((key) => ({ key, id: id(entries.filter((one) => nameOf(one[0]) === key)) })),
		odd: names.filter((name) => odd.has(name)),
	};
}

/** Prints the first file here that isn't what the index has, byte for byte. */
const OTHER_CONTENT = `files=$(git rev-parse --git-dir)/swarm-files
git ls-files -s | grep '^100' > "$files" || exit 0
cut -f2- "$files" | git hash-object --no-filters --stdin-paths | paste -d' ' - "$files" |
	awk '$1 != $3 { sub(/^[^\\t]*\\t/, ""); print; exit }'`;

/**
 * Prints the folder stages run in, made if need be: outside the repository, as Node and npm look for packages in every
 * folder above. Fails unless it is a real one that only this user can use.
 */
const STAGES = `t=$(cd "\${TMPDIR:-/tmp}" && pwd -P) || exit 1
d="$t/swarm-stages-$(id -u)"
mkdir -m 700 "$d" 2>/dev/null
if [ -L "$d" ] || [ ! -d "$d" ]; then why="is no folder"
elif [ ! -O "$d" ]; then why="is another user's"
else
	case $(ls -ld "$d") in
	drwx------*) printf %s "$d"; exit ;;
	*) why="is open to others" ;;
	esac
fi
echo "$d $why" >&2
exit 1`;

/** Prints a hash of all in node_modules: the content of each file, which of them can run, and where links lead. $1: a file to use. */
const PACKAGES = `set -e
export LC_ALL=C
if find -H node_modules -name "*
*" | grep -q .; then echo "a name in node_modules has a line break" >&2; exit 1; fi
find -H node_modules -type f | sort >"$1"
git hash-object --no-filters --stdin-paths <"$1" >"$1-ids"
{
	paste "$1-ids" "$1"
	find -H node_modules -type f -perm -u+x | sort
	{ if [ -L node_modules ]; then echo node_modules; fi; find -H node_modules -type l; } | sort | while IFS= read -r one; do
		printf '%s %s\\n' "$one" "$(readlink "$one")"
	done
} | git hash-object --stdin`;

/** How long one push address may take to say what it has. */
const LOOK_TIMEOUT_S = 20;

/** Prints whether address $1 has commit $3 on branch $2, at its tip or below; fails when it can't be asked. $4: its place in the list. */
const LOOK = `export GIT_TERMINAL_PROMPT=0
git ls-remote --exit-code -- "$1" "$2" >/dev/null 2>&1
case $? in 0) ;; 2) echo missing; exit ;; *) exit 1 ;; esac
git fetch -q --no-tags --no-auto-maintenance --no-write-fetch-head -- "$1" "+$2:refs/swarm/$4" >/dev/null 2>&1 || exit 1
git merge-base --is-ancestor "$3" "refs/swarm/$4"
case $? in 0) echo there ;; 1) echo missing ;; *) exit 1 ;; esac`;

/** A git repository as an agent in `cwd` sees it. */
export class Repo {
	private readonly env: ExecutionEnv;
	private readonly context: Context;
	/** The checkout the agent works in, and its folder below that checkout's top (`""`: the top). */
	readonly top: string;
	readonly prefix: string;
	/** The main checkout, which holds the worktrees. */
	readonly main: string;

	private constructor(env: ExecutionEnv, context: Context, top: string, prefix: string, main: string) {
		this.env = env;
		this.context = context;
		this.top = top;
		this.prefix = prefix;
		this.main = main;
	}

	static async at(env: ExecutionEnv, context: Context, folder = env.cwd): Promise<Repo> {
		const asked = async (flag: string) => {
			const { code, stdout } = await run(
				env,
				["git", "rev-parse", "--path-format=absolute", flag],
				folder,
				30,
				context,
			);
			if (code !== 0) throw new Error(`${named(folder)} is in no git repository`);
			return stdout.replace(/\n$/, "");
		};
		const top = await asked("--show-toplevel");
		const common = await asked("--git-common-dir");
		return new Repo(
			env,
			context,
			top,
			await asked("--show-prefix"),
			common.endsWith("/.git") ? common.slice(0, -"/.git".length) : top,
		);
	}

	/** The same repository for work that must end also after the call was stopped. */
	private lasting(): Repo {
		return new Repo(this.env, BACKGROUND_CONTEXT, this.top, this.prefix, this.main);
	}

	private ran(dir: string, args: readonly string[]): Promise<Ran> {
		return run(this.env, ["git", ...args], dir, GIT_TIMEOUT_S, this.context);
	}

	private async git(dir: string, ...args: string[]): Promise<string> {
		const { code, stdout, all } = await this.ran(dir, args);
		if (code !== 0) throw new Error(`git ${args[0]} failed: ${told(all)}`);
		return stdout.trim();
	}

	/** The commit `name` (a SHA, a branch, HEAD) is, read in the agent's checkout. */
	async commit(name: string): Promise<string> {
		const found = await this.find(name);
		if (found === undefined) throw new Error(`No commit ${named(name)}`);
		return found;
	}

	async find(name: string): Promise<string | undefined> {
		const args = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`];
		const { code, stdout } = await this.ran(this.top, args);
		return code === 0 ? stdout.trim() : undefined;
	}

	/** Runs `script`, or git with `args`, with `settings` as the only ones of the person. `raw`: attributes change no file. */
	private async frozen(
		dir: string,
		settings: string,
		args: readonly string[],
		{ script = 'exec git "$@"', raw = false, trim = true, timeout = GIT_TIMEOUT_S } = {},
	): Promise<string> {
		// The empty tree, which git knows by itself: attributes are read from there.
		const none = raw ? 'export GIT_ATTR_SOURCE="$(git hash-object -t tree /dev/null)"\n' : "";
		const command = ["/bin/sh", "-c", `${WATCHER}${onlyWith(settings)}${none}${script}`, "git", ...args];
		const { code, stdout, all } = await run(this.env, command, dir, timeout, this.context);
		if (code !== 0) throw new Error(`git ${args[0] ?? ""} failed: ${told(blanked(all))}`);
		return trim ? stdout.trim() : stdout;
	}

	/** The person's settings that hold in this repository and a stage needs, as they are now. */
	private async settings(): Promise<Entry[]> {
		const { code, stdout } = await this.ran(this.main, ["config", "--null", "--list", "--show-scope"]);
		// Not what git said: it may have a secret in it.
		if (code !== 0) throw new Error("Your git settings can't be read: git config --list fails");
		const fields = stdout.split("\0");
		const entries: Entry[] = [];
		for (let i = 0; i + 1 < fields.length; i += 2) {
			const [scope, entry] = [fields[i]!, entryOf(fields[i + 1]!)];
			if (scope !== "local" && scope !== "worktree" && NEEDED.test(entry[0])) entries.push(entry);
		}
		return entries;
	}

	/** The settings a stage of commit `sha` would get now. `gitDir`: those that stage's own copy has. */
	async settingsOf(sha: string, gitDir?: string): Promise<GitSettings> {
		if (gitDir === undefined) return settingsId(await this.settings(), sha);
		const [file, path] = [settingsOf(gitDir), gitDir.slice(0, -"/.git".length)];
		const args = ["config", "--null", "--list", "--file", file];
		const all = await this.frozen(path, "/dev/null", args, { trim: false });
		return settingsId(all.split("\0").slice(0, -1).map(entryOf), sha);
	}

	/** The names of settings for signing in that only this repository has, so no stage does. Not whole: one can hold a password. */
	async ownSignIn(): Promise<string[]> {
		const { stdout } = await this.ran(this.main, ["config", "--null", "--name-only", "--list", "--show-scope"]);
		const fields = stdout.split("\0");
		const own = fields.filter(
			(key, i) => i % 2 === 1 && /^(?:local|worktree)$/.test(fields[i - 1]!) && SIGN_IN.test(key),
		);
		return [...new Set(own.map(nameOf))];
	}

	/** Where a push to origin from `dir` goes, as git resolves it. */
	private async addresses(dir: string, settings?: string): Promise<string[]> {
		const args = ["remote", "get-url", "--push", "--all", "origin"];
		const all = await (settings === undefined ? this.git(dir, ...args) : this.frozen(dir, settings, args));
		// git prints one a line, so one with a line break in it would pass for two. It finds none (1) where a file names them.
		const set = ["config", "--null", "--get-regexp", "^remote\\.origin\\.(push)?url$"];
		const kept = await (settings === undefined
			? this.ran(dir, set).then(({ stdout }) => stdout)
			: this.frozen(dir, settings, set, { script: 'git "$@" || [ $? = 1 ]', trim: false }));
		if (kept.split("\0").some((one) => /[\p{Cc}\p{Zl}\p{Zp}]/u.test(entryOf(one)[1] ?? "")))
			throw new Error(
				"The address origin pushes to has a line break or another control character in it, so a person can't see where it goes. Set a plain one with git remote set-url",
			);
		return all.split("\n").map((one) => (/^[^/]*:/.test(one) ? one : resolve(this.main, one)));
	}

	/** Where a push of commit `sha` to origin goes. `gitDir`: from that stage's repository, with its settings. */
	async pushes(sha: string, gitDir?: string): Promise<Push[]> {
		const all = gitDir === undefined ? this.addresses(this.main) : this.addresses(gitDir, settingsOf(gitDir));
		return (await all).map((one) => ({ address: readable(one), id: idOf(one, sha) }));
	}

	/** Which of `others` commit `sha` is built on. One this repository doesn't have is none of them. */
	async contained(sha: string, others: readonly string[]): Promise<string[]> {
		const found: string[] = [];
		for (const other of others) {
			const args = ["--no-replace-objects", "merge-base", "--is-ancestor", other, sha];
			if ((await this.ran(this.main, args)).code === 0) found.push(other);
		}
		return found;
	}

	/** The folder for stages on this machine. */
	private async stages(): Promise<string> {
		const { code, stdout, all } = await run(
			this.env,
			["/bin/sh", "-c", STAGES],
			this.main,
			GIT_TIMEOUT_S,
			this.context,
		);
		if (code !== 0) throw new Error(`Nothing ran: the folder for stages can't be used: ${told(all)}`);
		return stdout;
	}

	/** Each `node_modules` in a folder above `path`. */
	private async above(path: string): Promise<string[]> {
		const found: string[] = [];
		for (let at = path; at !== ""; ) {
			at = at.slice(0, at.lastIndexOf("/"));
			const info = await this.env.fileInfo(`${at}/node_modules`, this.context);
			if (info.ok) found.push(`${at}/node_modules`);
			else if (info.error.code !== "not_found") throw info.error;
		}
		return found;
	}

	/** Whether packages are installed here. */
	async installed(): Promise<boolean> {
		return (await this.exists(`${this.top}/node_modules`)) || (await this.exists(`${this.main}/node_modules`));
	}

	/** The folders of submodules in commit `sha`, which are empty in a stage. */
	async submodules(sha: string): Promise<string[]> {
		const all = await this.git(this.main, "--no-replace-objects", "ls-tree", "-r", "-z", sha);
		return all
			.split("\0")
			.flatMap((line) => (line.startsWith("160000 ") ? [line.slice(line.indexOf("\t") + 1)] : []));
	}

	/** How many lines `sha` adds and removes since it left the remote's main branch, as last fetched. */
	async lines(sha: string): Promise<number> {
		for (const name of ["origin/HEAD", "origin/main", "origin/master"]) {
			const main = await this.find(`refs/remotes/${name}`);
			if (main === undefined) continue;
			const stat = await this.git(this.top, "--no-replace-objects", "diff", "--numstat", `${main}...${sha}`);
			// A binary file has "-" for both.
			return (stat.match(/^\d+\t\d+/gm) ?? []).flatMap((line) => line.split("\t")).reduce((n, one) => n + +one, 0);
		}
		const { code } = await this.ran(this.main, ["remote", "get-url", "origin"]);
		throw new Error(
			code === 0
				? `The remote "origin" has no main branch here (${named(this.top)}). Run git fetch origin, or push a main branch first`
				: `${named(this.top)} has no remote named "origin", where changes are pushed to. Add it with git remote add origin <address>, then run git fetch origin`,
		);
	}

	branch(name: string): Promise<string | undefined> {
		return this.find(`refs/heads/${name}`);
	}

	private async exists(path: string): Promise<boolean> {
		const found = await this.env.exists(path, this.context);
		if (!found.ok) throw found.error;
		return found.value;
	}

	/** Swarm `swarm`'s folder of worktrees in the main checkout, which git ignores there. */
	private async folder(swarm: string): Promise<string> {
		const root = `${this.main}/.pi/worktrees`;
		const folder = `${root}/swarm-${swarm}`;
		const made = await this.env.createDir(folder, { recursive: true }, this.context);
		if (!made.ok) throw made.error;
		if (!(await this.exists(`${root}/.gitignore`))) {
			const wrote = await this.env.writeFile(`${root}/.gitignore`, "*\n", this.context);
			if (!wrote.ok) throw wrote.error;
		}
		return folder;
	}

	/** The worktrees git lists, and why each is locked. */
	private async all(): Promise<{ path: string; lock: string | undefined; fields: string[] }[]> {
		return (await this.git(this.main, "worktree", "list", "--porcelain", "-z")).split("\0\0").flatMap((record) => {
			const [entry, ...fields] = record.split("\0");
			if (!entry?.startsWith("worktree ")) return [];
			const lock = fields.find((other) => other.startsWith("locked "))?.slice("locked ".length);
			return [{ path: entry.slice("worktree ".length), lock, fields }];
		});
	}

	/** The worktree git lists with `field`. */
	private async listed(field: string) {
		return (await this.all()).find(({ fields }) => fields.includes(field));
	}

	/** Where branch `branch` is checked out. */
	private async checkout(branch: string): Promise<string | undefined> {
		return (await this.listed(`branch refs/heads/${branch}`))?.path;
	}

	/**
	 * The worktree `name` of swarm `swarm` on `branch`, made from commit `from` unless it is there already (a call
	 * cut off by a restart, asked again). A failure removes what this call made. `created` and `newBranch` say whether this
	 * call made the worktree and the branch, `tip` the commit the branch was at.
	 */
	async worktree(
		swarm: string,
		name: string,
		branch: string,
		from: string,
	): Promise<{ path: string; created: boolean; newBranch: boolean; tip: string }> {
		const path = `${await this.folder(swarm)}/${name}`;
		const there = await this.listed(`branch refs/heads/${branch}`);
		// Left by a start that was cut off; git prunes no locked worktree.
		if (there?.lock?.startsWith(MAKING)) await this.git(this.main, "worktree", "unlock", there.path);
		let held = there?.path;
		if (held !== undefined && !(await this.exists(held))) {
			// A folder deleted by hand stays registered, and holds the branch, until git prunes it.
			await this.git(this.main, "worktree", "prune");
			held = await this.checkout(branch);
		}
		if (held !== undefined) {
			if (!held.endsWith(`/.pi/worktrees/swarm-${swarm}/${name}`))
				throw new Error(`Branch ${branch} is checked out in ${named(held)}`);
			return { path: held, created: false, newBranch: false, tip: await this.commit(`refs/heads/${branch}`) };
		}
		if (await this.exists(path)) throw new Error(`${named(path)} is in the way: it is no worktree of ${branch}`);
		// git makes no branch that is there already, so its answer tells whose the branch is.
		const newBranch = (await this.ran(this.main, ["branch", "--no-track", branch, from])).code === 0;
		const tip = newBranch ? from : await this.commit(`refs/heads/${branch}`);
		const lasting = this.lasting();
		const lock = `${MAKING}${uuidv7()}`;
		try {
			await this.git(this.main, "worktree", "add", "--lock", "--reason", lock, path, branch);
		} catch (error) {
			const own = await lasting.listed(`locked ${lock}`);
			if (own !== undefined) await lasting.drop(own.path);
			if (newBranch && (await lasting.checkout(branch)) === undefined)
				await lasting.ran(this.main, ["update-ref", "-d", `refs/heads/${branch}`, from]);
			if (own === undefined && (await lasting.exists(path)))
				throw new Error(`${(error as Error).message}\n${named(path)} stays: it may be someone else's`);
			throw error;
		}
		await lasting.ran(this.main, ["worktree", "unlock", path]);
		return { path, created: true, newBranch, tip };
	}

	/** Removes a worktree this plugin made and nobody works in, a locked one too. */
	private async drop(path: string): Promise<boolean> {
		const { code } = await this.ran(this.main, ["worktree", "remove", "--force", "--force", path]);
		await this.ran(this.main, ["worktree", "prune"]);
		return code === 0;
	}

	async uncommitted(path: string): Promise<boolean> {
		return (await this.git(path, "status", "--porcelain", "--untracked-files=normal")) !== "";
	}

	/**
	 * Merges `sources` into `branch` in a worktree of its own: all of them, or on a conflict none.
	 */
	async integrate(swarm: string, branch: string, base: string, sources: readonly string[]) {
		const commits: { source: string; sha: string }[] = [];
		for (const source of sources) {
			const sha = await this.branch(source);
			if (sha === undefined) throw new Error(`No branch ${named(source)}`);
			commits.push({ source, sha });
		}
		const had = await this.branch(branch);
		const { path, created } = await this.worktree(swarm, "integration", branch, base);
		if (await this.uncommitted(path))
			throw new Error(`${named(path)} has uncommitted files: commit or remove them first`);
		const start = await this.git(path, "rev-parse", "HEAD");
		for (const { source, sha } of commits) {
			const args = ["merge", "--no-overwrite-ignore", "--no-squash", "--commit", "--no-edit", sha];
			let merged: Ran | undefined;
			try {
				merged = await this.ran(path, args);
				if (merged.code === 0 && !(await this.uncommitted(path))) continue;
			} catch (error) {
				await this.lasting().unmerge(path, start, created, had === undefined ? branch : undefined);
				throw error;
			}
			await this.lasting().unmerge(path, start, created, had === undefined ? branch : undefined);
			throw new Error(`${named(source)} doesn't merge, so nothing was merged: ${told(merged.all)}`);
		}
		return { path, sha: await this.git(path, "rev-parse", "HEAD") };
	}

	private async unmerge(path: string, start: string, created: boolean, newBranch: string | undefined): Promise<void> {
		await this.ran(path, ["merge", "--abort"]);
		// Unlike --hard, --merge refuses to overwrite unrelated local changes.
		await this.ran(path, ["reset", "--merge", start]);
		if (!created) return;
		await this.drop(path);
		if (newBranch !== undefined) await this.ran(this.main, ["update-ref", "-d", `refs/heads/${newBranch}`, start]);
	}

	/**
	 * Runs `commands` with `shell` at commit `sha` in a clean worktree removed after them, up to the first that fails. The top
	 * `node_modules` is copied in, so checks need no install. A command that changes the checkout fails the check, as
	 * the next one would test something else. `stage`: in a repository of its own outside this one, instead of a worktree.
	 */
	async check(swarm: string, sha: string, commands: readonly string[], shell: Shell, stage?: StageRun) {
		const id = uuidv7();
		const name = `${stage ? STAGE : "_check-"}${id}`;
		const path = `${await (stage ? this.stages() : this.folder(swarm))}/${name}`;
		const gitDir = `${path}/.git`;
		const git = (...args: string[]) =>
			stage ? this.frozen(path, settingsOf(gitDir), args, { raw: true }) : this.git(path, ...args);
		const gone = await stage?.holds?.({ id, path });
		if (!stage) checking.add(name);
		try {
			if (stage) await this.clean(path, sha, id);
			else await this.git(this.main, "worktree", "add", "--detach", path, sha);
			const bare = commands.length === 0 || (stage !== undefined && stage.packages === undefined);
			for (const from of bare ? [] : new Set([this.top, this.main])) {
				if (!(await this.exists(`${from}/node_modules`)) || (await this.exists(`${path}/node_modules`))) continue;
				const copy = 'if [ "$(uname)" = Darwin ]; then cp -cRP "$1" "$2"; else cp -RP --reflink=auto "$1" "$2"; fi';
				const args = [
					"/bin/sh",
					"-c",
					`${stage ? WATCHER : ""}${copy}`,
					"copy",
					`${from}/node_modules`,
					`${path}/node_modules`,
				];
				const { code, all } = await run(this.env, args, path, COPY_TIMEOUT_S, this.context);
				if (code !== 0) throw new Error(`Couldn't copy node_modules: ${told(all)}`);
			}
			const above = stage && commands.length > 0 ? await this.above(path) : [];
			if (above.length > 0 && stage?.packages === undefined)
				throw new Error(
					`Nothing ran: a stage with an approval gets no installed packages, but its commands would find those in ${above.map(named).join(", ")}`,
				);
			if (stage?.packages !== undefined) {
				const how = { script: PACKAGES, timeout: COPY_TIMEOUT_S };
				const there = !bare && (await this.exists(`${path}/node_modules`));
				const hash = there
					? this.frozen(path, settingsOf(gitDir), [`${gitDir}/swarm-packages`], how)
					: Promise.resolve("");
				await Promise.all([hash, stage.packages(hash, above)]);
			}
			for (const command of commands) {
				const ran = await shell(command, `${path}/${this.prefix}`, stage ? gitDir : undefined);
				// Before the cut, which could take away what a secret is known by.
				const output = blanked(ran.output.trim()).slice(-OUTPUT_TAIL);
				const failed = { command: blanked(command), exitCode: ran.code, output };
				if (ran.code !== 0) return failed;
				const changed = await git(
					...["status", "--porcelain", "--untracked-files=all", "--", ".", ":(exclude,glob)**/node_modules/**"],
				);
				if (changed !== "" || (await git("rev-parse", "HEAD")) !== sha)
					return { ...failed, output: `The command changed the checkout, which a check must not:\n${changed}` };
			}
			await stage?.after?.(gitDir);
			return undefined;
		} finally {
			checking.delete(name);
			await (stage ? this.lasting().removeClean(path) : this.lasting().drop(path));
			await gone?.();
		}
	}

	/**
	 * Makes a repository at `path` with commit `sha` checked out and nothing else of this one: git checks each object it
	 * takes over, and the hooks, settings and replacements here don't reach it. Its origin is where a push goes now, and of
	 * the person's settings it has a copy, taken first: what changes in them later changes nothing here.
	 */
	private async clean(path: string, sha: string, id: string): Promise<void> {
		const format = sha.length === 64 ? "sha256" : "sha1";
		const settings = settingsOf(`${path}/.git`);
		const git = (...args: string[]) => this.frozen(path, settings, args);
		await this.frozen(this.main, "/dev/null", ["init", "-q", "--template=", `--object-format=${format}`, path]);
		const owned = await this.env.writeFile(ownerOf(`${path}/.git`), id, this.context);
		if (!owned.ok) throw owned.error;
		// Empty first: a setting can be a password, which nobody else on the machine may read.
		for (const text of ["", (await this.settings()).map(setting).join("")]) {
			const wrote = await this.env.writeFile(settings, text, this.context);
			if (!wrote.ok) throw wrote.error;
			await run(this.env, ["chmod", "600", settings], path, GIT_TIMEOUT_S, this.context);
		}
		const addresses = await this.addresses(this.main, settings);
		await git("config", "core.hooksPath", "/dev/null");
		await git("remote", "add", "origin", addresses[0]!);
		for (const address of addresses) await git("config", "--add", "remote.origin.pushurl", address);
		const fetch = ["fetch", "-q", "--no-tags", "--no-auto-maintenance", "--update-shallow", this.main, sha];
		await this.frozen(path, settings, ["-c", "protocol.version=2", ...fetch], { timeout: COPY_TIMEOUT_S });
		await this.frozen(path, settings, ["checkout", "-q", "--detach", sha], { raw: true });
		const attributes = 'git ls-files -z | git check-attr --stdin -z "$@"';
		const filters = (await this.frozen(path, settings, ["filter"], { script: attributes })).split("\0");
		for (let i = 0; i + 2 < filters.length; i += 3) {
			const [file, , filter] = filters.slice(i, i + 3);
			if (filter !== "unspecified" && filter !== "unset")
				throw new Error(
					`Nothing ran: ${named(file!)} needs git's filter ${named(filter!)} (.gitattributes), as files of Git LFS do, and a stage has files only as the commit holds them`,
				);
		}
		const other = await this.frozen(path, settings, [], { script: OTHER_CONTENT });
		if (other !== "")
			throw new Error(`Nothing ran: git checked ${named(other)} out with other content than the commit has`);
	}

	/**
	 * Whether `branch` has commit `sha` at each address the stage's repository `gitDir` pushes to, asked with its settings.
	 * Why one can't be asked is not said: git's words can have a sign-in in them.
	 */
	async arrived(gitDir: string, sha: string, branch: string): Promise<Arrived> {
		const [path, settings] = [gitDir.slice(0, -"/.git".length), settingsOf(gitDir)];
		// As they were set: git turns them into the addresses it pushes to, also when it fetches.
		const all = await this.frozen(path, settings, ["config", "--local", "--get-all", "remote.origin.pushurl"]);
		const states = await Promise.all(
			all.split("\n").map(async (address, at): Promise<Arrived[number]> => {
				const args = [address, `refs/heads/${branch}`, sha, `${at}`];
				const how = { script: LOOK, timeout: LOOK_TIMEOUT_S };
				const said = await this.frozen(path, settings, args, how).catch(() => "unknown");
				return said === "there" || said === "missing" ? said : "unknown";
			}),
		);
		if (this.context.abortSignal?.aborted) throw this.context.abortSignal.reason;
		return states;
	}

	private async removeClean(path: string): Promise<void> {
		// The settings first: the rest can take long.
		for (const one of [settingsOf(`${path}/.git`), path]) {
			const removed = await this.env.remove(one, { recursive: true, force: true }, this.context);
			if (!removed.ok && removed.error.code !== "not_directory") throw removed.error;
		}
	}

	/** Removes check worktrees a restart left behind. Repositories of stages are the server's to clear: `src/folders.ts`. */
	async dropChecks(swarm: string): Promise<void> {
		const listed = await this.env.listDir(await this.folder(swarm), this.context);
		if (!listed.ok) throw listed.error;
		for (const { name, path } of listed.value)
			if (name.startsWith("_check-") && !checking.has(name)) await this.drop(path);
	}

	/**
	 * The worktrees a start of swarm `swarm` made and was cut off before it unlocked them, still on their member's branch.
	 * Only that lock tells them from one someone else made there.
	 */
	async cutOff(swarm: string): Promise<{ name: string; path: string; branch: string }[]> {
		return (await this.all()).flatMap(({ path, lock, fields }) => {
			const name = path.slice(path.lastIndexOf("/") + 1);
			const branch = `swarm/${swarm}/${name}`;
			const own = path.endsWith(`/.pi/worktrees/swarm-${swarm}/${name}`) && lock?.startsWith(MAKING);
			return own && fields.includes(`branch refs/heads/${branch}`) ? [{ name, path, branch }] : [];
		});
	}

	/** Takes the lock of a start that was cut off away and answers it; anyone else's stays, and git then keeps the worktree. */
	private async unlockOwn(path: string): Promise<string | undefined> {
		const lock = (await this.all()).find((one) => one.path === path)?.lock;
		if (!lock?.startsWith(MAKING)) return undefined;
		await this.git(this.main, "worktree", "unlock", path);
		return lock;
	}

	/** Removes a worktree, or says why it is kept: work in it would be lost. */
	async remove(path: string): Promise<string | undefined> {
		if (!(await this.exists(path))) {
			await this.unlockOwn(path);
			await this.git(this.main, "worktree", "prune");
			return undefined;
		}
		if (await this.uncommitted(path)) return "it has uncommitted files";
		// Files git was told not to look at (assume-unchanged, skip-worktree): the status says nothing of them.
		for (const line of (await this.git(path, "ls-files", "-v", "-z")).split("\0")) {
			const file = line.slice(2);
			if (!/^[a-zS] /.test(line) || !(await this.exists(`${path}/${file}`))) continue;
			if ((await this.git(path, "hash-object", "--", file)) !== (await this.git(path, "rev-parse", `:${file}`)))
				return `it has changes hidden from git's status: ${named(file)}`;
		}
		const ignored = (
			await this.git(path, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z")
		)
			.split("\0")
			.filter((file) => file !== "" && !/(^|\/)node_modules\/?$/.test(file));
		if (ignored.length > 0) return `it has ignored files: ${ignored.slice(0, 5).map(named).join(", ")}`;
		const log = await this.git(path, "reflog", "show", "--no-show-signature", "--format=%H%x09%gs", "HEAD");
		if (log === "") return "its HEAD has no reflog, so commits left behind can't be ruled out";
		const entries = log.split("\n").map((line) => line.split("\t", 2));
		// An amend replaces the commit before it, which is not left behind.
		const visited = entries.flatMap(([sha], index) =>
			entries[index - 1]?.[1]?.startsWith("commit (amend):") ? [] : [sha!],
		);
		const lost = await this.git(
			this.main,
			"rev-list",
			"--max-count=1",
			...new Set(visited),
			"--not",
			"--glob=refs/*",
		);
		if (lost !== "") return `commit ${lost.slice(0, 12)} is on no branch`;
		const lasting = this.lasting();
		const lock = await lasting.unlockOwn(path);
		const { code, all } = await lasting.ran(this.main, ["worktree", "remove", path]);
		if (code === 0) return undefined;
		// Only that lock lets a later cleanup find it.
		if (lock !== undefined) await lasting.git(this.main, "worktree", "lock", "--reason", lock, path);
		return `git doesn't remove it: ${told(all)}`;
	}

	/** Deletes `branch` when `into` or the main checkout's HEAD has all of it; false: kept. */
	async deleteMerged(branch: string, into: string | undefined): Promise<boolean> {
		const sha = await this.branch(branch);
		if (sha === undefined) return true;
		if ((await this.checkout(branch)) !== undefined) return false;
		for (const target of ["HEAD", ...(into === undefined ? [] : [`refs/heads/${into}`])]) {
			if ((await this.ran(this.main, ["merge-base", "--is-ancestor", sha, target])).code !== 0) continue;
			await this.git(this.main, "update-ref", "-d", `refs/heads/${branch}`, sha);
			return true;
		}
		return false;
	}
}
