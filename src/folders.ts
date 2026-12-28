// The folders stages run in now, each with a copy of the person's git settings, which can hold a password. A worker names
// one here before it makes it and takes it back once it is gone; of a killed worker, the server clears it.
import { hostname } from "node:os";
import {
	bool,
	type Context,
	type Ctx,
	type FacetHost,
	map,
	method,
	obj,
	opt,
	type PiRoamPrincipal,
	reportError,
	type Static,
	sleep,
	str,
	type ThingId,
	until,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { type ExecutionEnv, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { type MachineKeep, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { Kept, StageFolder } from "../contract.ts";
import { swarmPlugin } from "../plugin.ts";
import { ownerOf, STAGE } from "./git.ts";
import { settingsOf } from "./shell.ts";

/** `kept`: why it stays, once it could not be cleared; `hidden`: a person took its line off the board. */
const Held = obj({ swarm: str(), workspace: WorkspaceId, folder: StageFolder, kept: opt(Kept), hidden: opt(bool()) });
type Held = Static<typeof Held>;

const Stored = swarmPlugin.document("stage-folders", {
	version: 1,
	schema: obj({ folders: map(Held) }),
	persist: true,
	checkpointWhen: () => true,
	initial: () => ({ folders: {} }),
});

export const Folders = swarmPlugin.local("stage-folders-store", {
	version: 1,
	params: {},
	members: {
		folders: map(Held),
		put: method(Held),
		keep: method(obj({ id: str(), why: Kept })),
		/** Until it stays for another reason than `away`. */
		hide: method(obj({ id: str() })),
		drop: method(obj({ id: str() })),
	},
});

export function serveFolders(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Folders, (_params, self) => {
		const stored = self.document(Stored);
		return {
			folders: self.derive([stored], ([{ folders }]) => folders),
			put: async (held, ctx) => {
				await stored.change((draft) => {
					draft.folders[held.folder.id] = held;
				}, ctx);
				return null;
			},
			keep: async ({ id, why }, ctx) => {
				await stored.change((draft) => {
					const held = draft.folders[id];
					if (held === undefined) return;
					held.kept = why;
					if (why !== "away") delete held.hidden;
				}, ctx);
				return null;
			},
			hide: async ({ id }, ctx) => {
				await stored.change((draft) => {
					const held = draft.folders[id];
					if (held !== undefined) held.hidden = true;
				}, ctx);
				return null;
			},
			drop: async ({ id }, ctx) => {
				await stored.change((draft) => {
					delete draft.folders[id];
				}, ctx);
				return null;
			},
		};
	});
}

/** Why a folder is not even tried. */
class Stays extends Error {
	readonly why: Kept;
	constructor(path: string, why: Kept, words: string) {
		super(`${path} stays, with a copy of git settings that may hold a password: ${words}`);
		this.why = why;
	}
}

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";

/**
 * Removes the folder a stage left, its settings first and what says whose it is last, so that a try that
 * fails halfway can be made again. Refuses any that isn't provably that one: right in the folder for stages, reached
 * through no link, with its id inside. One that is gone is fine.
 */
export async function clearLeft(env: ExecutionEnv, { id, path }: StageFolder, context: Context) {
	const kindOf = async (at: string) => {
		const found = await env.fileInfo(at, context);
		if (found.ok) return found.value.kind;
		if (found.error.code === "not_found") return undefined;
		throw found.error;
	};
	const remove = async (at: string, recursive = false) => {
		const removed = await env.remove(at, { recursive, force: true }, context);
		if (!removed.ok) throw removed.error;
	};
	const leave = (words: string) => new Stays(path, "unsure", words);
	const parent = path.slice(0, path.lastIndexOf("/"));
	if (!new RegExp(`^/.+/swarm-stages-\\d+/${STAGE}${UUID}$`).test(path)) throw leave("it is not where stages run");
	const kind = await kindOf(path);
	if (kind === undefined) return;
	const real = await env.canonicalPath(parent, context);
	if (!real.ok) throw real.error;
	const gitDir = `${path}/.git`;
	if (real.value !== parent || kind !== "directory" || (await kindOf(gitDir)) !== "directory")
		throw leave("a link, or no folder, is in its place");
	const owner =
		(await kindOf(ownerOf(gitDir))) === "file" ? await env.readTextFile(ownerOf(gitDir), context) : undefined;
	if (owner?.ok !== true || owner.value !== id) throw leave("nothing in it says that this stage made it");
	await remove(settingsOf(gitDir));
	for (const [at, last] of [
		[path, gitDir],
		[gitDir, ownerOf(gitDir)],
	]) {
		const listed = await env.listDir(at!, context);
		if (!listed.ok) throw listed.error;
		for (const { name } of listed.value) if (`${at}/${name}` !== last) await remove(`${at}/${name}`, true);
	}
	await remove(path, true);
}

/** Whether process `pid` is there. One that took its number counts too: the folder stays then. */
function runs(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

/** What a killed worker left running ends within a second or two, by `WATCHER`. */
const LOOK_MS = 3_000;

/** Clears what killed workers left, also those of a server before this one, as long as `live` goes on. */
export async function clearKilled(root: Ctx<PiRoamPrincipal>, keep: () => MachineKeep, live: Context): Promise<void> {
	const { folders, keep: mark, drop } = await root.get(Folders, {});
	const things = await root.get(Things, {});
	const here = await root.get(OneThing, { kind: ThisDevice.name });
	const known = new Set<string>();
	/** Gone at the last look; and failed once, or twice: then they are tried again with the next stage, or after a while. */
	const [gone, once, failed] = [new Set<string>(), new Set<string>(), new Set<string>()];
	let looks = 0;
	const clear = async ({ workspace, folder }: Held) => {
		const machine = folder.machine as ThingId;
		// Elsewhere another Pi may have the same record, from a copy of this one's data.
		const elsewhere = folder.host !== hostname() && machine !== (await until(here.thing, (id) => id !== "", live));
		const reach = (at: WorkspaceId) => reachMachine(things, keep(), at, machine, live);
		const host = (await reach(workspace)) ?? (await reach(await things.pi({}, live)));
		if (host === undefined) throw new Stays(folder.path, "away", "its machine can't be reached");
		if (elsewhere) {
			const found = await host.env.exists(folder.path, live);
			if (found.ok && !found.value) return;
			throw new Stays(folder.path, "away", `${folder.host} made it, where its stage may still run`);
		}
		await clearLeft(host.env, folder, live);
	};
	for (;;) {
		await until(folders, (all) => Object.keys(all).length > 0, live);
		const all = Object.entries(folders.value);
		// A person may have deleted one meanwhile.
		if (all.some(([id]) => !known.has(id)) || ++looks % 10 === 0) failed.clear();
		for (const [id, held] of all) {
			known.add(id);
			if (failed.has(id) || runs(held.folder.pid)) continue;
			if (!gone.has(id)) {
				gone.add(id);
				continue;
			}
			try {
				await clear(held);
				await drop({ id }, root);
			} catch (error) {
				live.abortSignal?.throwIfAborted();
				// Something may still have written there.
				if (!once.has(id)) {
					once.add(id);
					continue;
				}
				failed.add(id);
				const why = error instanceof Stays ? error.why : "failed";
				if (held.kept === why) continue;
				reportError("swarm: clearing the folder of a stage whose worker was killed", error, live);
				await mark({ id, why }, root);
			}
		}
		await sleep(LOOK_MS, live);
	}
}
