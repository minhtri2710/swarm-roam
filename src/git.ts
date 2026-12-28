// Git for a swarm's worktrees, ported from pi-swarm: every command runs in the calling agent's environment, and nothing
// here touches the person's own checkout or branches.
import { scryptSync } from "node:crypto";
import { resolve } from "node:path/posix";
import { BACKGROUND_CONTEXT, type Context, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import type { Push } from "../contract.ts";
import { blanked } from "./secrets.ts";
import type { Shell } from "./shell.ts";

const GIT_TIMEOUT_S = 120;
const COPY_TIMEOUT_S = 600;
const OUTPUT_TAIL = 2_000;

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

/** Begins the name of a stage's repository, in the swarm's folder of worktrees. */
const STAGE = "_stage-";

/** The check worktrees and stages' repositories in use now, by this worker. */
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
			if (code !== 0) throw new Error(`${folder} is in no git repository`);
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
		if (code !== 0) throw new Error(`git ${args[0]} failed: ${all.trim().slice(-OUTPUT_TAIL)}`);
		return stdout.trim();
	}

	/** The commit `name` (a SHA, a branch, HEAD) is, read in the agent's checkout. */
	async commit(name: string): Promise<string> {
		const found = await this.find(name);
		if (found === undefined) throw new Error(`No commit ${name}`);
		return found;
	}

	async find(name: string): Promise<string | undefined> {
		const args = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`];
		const { code, stdout } = await this.ran(this.top, args);
		return code === 0 ? stdout.trim() : undefined;
	}

	/** Where a push to origin from `dir` goes, as git resolves it. */
	private async addresses(dir: string): Promise<string[]> {
		const all = await this.git(dir, "remote", "get-url", "--push", "--all", "origin");
		return all.split("\n").map((one) => (/^[^/]*:/.test(one) ? one : resolve(this.main, one)));
	}

	/** Where a push of commit `sha` to origin from `dir` goes. */
	async pushes(sha: string, dir = this.main): Promise<Push[]> {
		return (await this.addresses(dir)).map((one) => ({ address: readable(one), id: idOf(one, sha) }));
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
				? `The remote "origin" has no main branch here (${this.top}). Run git fetch origin, or push a main branch first`
				: `${this.top} has no remote named "origin", where changes are pushed to. Add it with git remote add origin <address>, then run git fetch origin`,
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
				throw new Error(`Branch ${branch} is checked out in ${held}`);
			return { path: held, created: false, newBranch: false, tip: await this.commit(`refs/heads/${branch}`) };
		}
		if (await this.exists(path)) throw new Error(`${path} is in the way: it is no worktree of ${branch}`);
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
				throw new Error(`${(error as Error).message}\n${path} stays: it may be someone else's`);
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
			if (sha === undefined) throw new Error(`No branch ${source}`);
			commits.push({ source, sha });
		}
		const had = await this.branch(branch);
		const { path, created } = await this.worktree(swarm, "integration", branch, base);
		if (await this.uncommitted(path)) throw new Error(`${path} has uncommitted files: commit or remove them first`);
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
			throw new Error(`${source} doesn't merge, so nothing was merged: ${merged.all.trim().slice(-OUTPUT_TAIL)}`);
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
	 * the next one would test something else. `stage`: in a repository of its own instead of a worktree.
	 */
	async check(swarm: string, sha: string, commands: readonly string[], shell: Shell, stage = false) {
		const name = `${stage ? STAGE : "_check-"}${uuidv7()}`;
		const path = `${await this.folder(swarm)}/${name}`;
		checking.add(name);
		try {
			if (stage) await this.clean(path, sha);
			else await this.git(this.main, "worktree", "add", "--detach", path, sha);
			for (const from of new Set([this.top, this.main])) {
				if (!(await this.exists(`${from}/node_modules`)) || (await this.exists(`${path}/node_modules`))) continue;
				const copy = 'if [ "$(uname)" = Darwin ]; then cp -cRP "$1" "$2"; else cp -RP --reflink=auto "$1" "$2"; fi';
				const args = ["/bin/sh", "-c", copy, "copy", `${from}/node_modules`, `${path}/node_modules`];
				const { code, all } = await run(this.env, args, path, COPY_TIMEOUT_S, this.context);
				if (code !== 0) throw new Error(`Couldn't copy node_modules: ${all.slice(-OUTPUT_TAIL)}`);
			}
			for (const command of commands) {
				const ran = await shell(command, `${path}/${this.prefix}`, stage ? `${path}/.git/swarm-began` : undefined);
				// Before the cut, which could take away what a secret is known by.
				const output = blanked(ran.output.trim()).slice(-OUTPUT_TAIL);
				const failed = { command: blanked(command), exitCode: ran.code, output };
				if (ran.code !== 0) return failed;
				const changed = await this.git(
					path,
					...["status", "--porcelain", "--untracked-files=all", "--", ".", ":(exclude,glob)**/node_modules/**"],
				);
				if (changed !== "" || (await this.git(path, "rev-parse", "HEAD")) !== sha)
					return { ...failed, output: `The command changed the checkout, which a check must not:\n${changed}` };
			}
			return undefined;
		} finally {
			checking.delete(name);
			await (stage ? this.lasting().removeClean(path) : this.lasting().drop(path));
		}
	}

	/**
	 * Makes a repository at `path` with commit `sha` checked out and nothing else of this one: git checks each object it
	 * takes over, and the hooks, settings and replacements here don't reach it. Its origin is where a push goes now.
	 */
	private async clean(path: string, sha: string): Promise<void> {
		const addresses = await this.addresses(this.main);
		const format = sha.length === 64 ? "sha256" : "sha1";
		await this.git(
			this.main,
			"-c",
			"core.hooksPath=/dev/null",
			"init",
			"-q",
			"--template=",
			`--object-format=${format}`,
			path,
		);
		await this.git(path, "config", "core.hooksPath", "/dev/null");
		await this.git(path, "remote", "add", "origin", addresses[0]!);
		for (const address of addresses) await this.git(path, "config", "--add", "remote.origin.pushurl", address);
		const fetch = [
			"git",
			"-c",
			"protocol.version=2",
			"fetch",
			"-q",
			"--no-tags",
			"--no-auto-maintenance",
			"--update-shallow",
			this.main,
			sha,
		];
		const { code, all } = await run(this.env, fetch, path, COPY_TIMEOUT_S, this.context);
		if (code !== 0) throw new Error(`Couldn't take over commit ${sha}: ${all.trim().slice(-OUTPUT_TAIL)}`);
		await this.git(path, "checkout", "-q", "--detach", sha);
	}

	private async removeClean(path: string): Promise<void> {
		const removed = await this.env.remove(path, { recursive: true, force: true }, this.context);
		if (!removed.ok) throw removed.error;
	}

	/** Removes check worktrees, and repositories of stages, a restart left behind. */
	async dropChecks(swarm: string): Promise<void> {
		const listed = await this.env.listDir(await this.folder(swarm), this.context);
		if (!listed.ok) throw listed.error;
		for (const { name, path } of listed.value) {
			if (checking.has(name)) continue;
			if (name.startsWith("_check-")) await this.drop(path);
			else if (name.startsWith(STAGE)) await this.removeClean(path);
		}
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
				return `it has changes hidden from git's status: ${file}`;
		}
		const ignored = (
			await this.git(path, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z")
		)
			.split("\0")
			.filter((file) => file !== "" && !/(^|\/)node_modules\/?$/.test(file));
		if (ignored.length > 0) return `it has ignored files: ${ignored.slice(0, 5).join(", ")}`;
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
		return `git doesn't remove it: ${all.trim().slice(-OUTPUT_TAIL)}`;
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
