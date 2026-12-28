import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { BACKGROUND_CONTEXT as context, uuidv7 } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { clearLeft } from "../src/folders.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "swarm-folders-")));
after(() => rmSync(dir, { recursive: true, force: true }));
const env = new NodeExecutionEnv({ cwd: dir });
const SWARM = "01a2a648-8f38-718b-bc08-ed3d2f03707d";
const own = join(dir, "repo/.pi/worktrees/swarm-2f03707d");

function made(at = own) {
	const id = uuidv7();
	const path = join(at, `_stage-${id}`);
	mkdirSync(join(path, ".git"), { recursive: true });
	writeFileSync(join(path, ".git/swarm-owner"), id);
	writeFileSync(join(path, ".git/swarm-settings"), "password");
	return { id, path, machine: "m", pid: 2, host: "h" };
}
const clear = (one: ReturnType<typeof made>, swarm = SWARM) => clearLeft(env, swarm, one, context);
const whole = ({ path }: { path: string }) => existsSync(join(path, ".git/swarm-settings"));

it("removes the folder of the stage that is over, and none beside it", async () => {
	const [one, beside] = [made(), made()];
	await clear(one);
	assert.deepEqual([existsSync(one.path), whole(beside)], [false, true]);
	await clear(one);
	await clear(beside);
	assert.deepEqual(readdirSync(own), []);
});

it("leaves whatever isn't provably that stage's folder", async () => {
	const other = made(join(dir, "elsewhere/.pi/worktrees/swarm-2f03707d"));
	const link = join(own, `_stage-${other.id}`);
	symlinkSync(other.path, link);
	await assert.rejects(clear({ ...other, path: link }), /stays.*password.*a link/);
	const inner = made();
	renameSync(join(inner.path, ".git"), join(dir, "moved"));
	symlinkSync(join(dir, "moved"), join(inner.path, ".git"));
	await assert.rejects(clear(inner), /a link/);
	assert.equal(existsSync(join(dir, "moved/swarm-settings")), true);
	// The swarm's own folder is a link.
	const through = join(dir, "linked/.pi/worktrees");
	mkdirSync(through, { recursive: true });
	symlinkSync(join(dir, "elsewhere/.pi/worktrees/swarm-2f03707d"), join(through, "swarm-2f03707d"));
	await assert.rejects(clear({ ...other, path: join(through, "swarm-2f03707d", `_stage-${other.id}`) }), /a link/);
	const [mine, theirs] = [made(), made()];
	await assert.rejects(clear({ ...mine, path: theirs.path }), /nothing in it says/);
	await assert.rejects(clear(mine, "another-swarm"), /no stage's folder/);
	for (const path of [own, dir, join(own, ".."), `${mine.path}/../..`, `${mine.path}/.git`])
		await assert.rejects(clear({ ...mine, path }), /no stage's folder/);
	assert.deepEqual([other, mine, theirs].map(whole), [true, true, true]);
});
