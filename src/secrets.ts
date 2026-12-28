// Secrets known by their shape, blanked in what is kept of a command. Others get through.
const ALONE = [
	/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
	/\b(?:gh[pousr]_|github_pat_|glpat-|npm_|sk-|xox[abeprs]-|AIza)[\w-]{10,}/g,
	/\b(?:AKIA|ASIA)[A-Z\d]{16}\b/g,
	/\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]*/g,
	/(?<=:\/\/)[^/\s@:]*:[^/\s@]+(?=@)/g,
	/(?<=\bauthorization: *(?:basic|bearer|token) +)[^\s"']+/gi,
];
/** A value given to such a name, unless it is a variable's. */
const NAMED = /((?:token|secret|password|passwd|api[-_]?key|access[-_]?key)["']? *[=:] *["']?)(?![$*])[^\s"',;]{6,}/gi;

export const blanked = (text: string): string =>
	ALONE.reduce((left, shape) => left.replace(shape, "***"), text).replace(NAMED, "$1***");
