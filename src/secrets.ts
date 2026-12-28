// Secrets known by their shape, blanked in what is kept of a command. Others get through.
const ALONE = [
	/(?<=\bextraheader(?: *= *| +)["'][\w-]+: *)(?![^\n"']*\$[\w{(])[^\s"'][^\n"']*/gi,
	/(?<=\bextraheader(?: *= *| +)[\w-]+: *)(?![^\n]*\$[\w{(])\S[^\n]*/gi,
	/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
	/\b(?:gh[pousr]_|github_pat_|glpat-|npm_|sk-|xox[abeprs]-|AIza)[\w-]{10,}/g,
	/\b(?:AKIA|ASIA)[A-Z\d]{16}\b/g,
	/\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]*/g,
	/(?<=:\/\/)[^/\s@:]*:[^/\s@]+(?=@)/g,
	/(?<=\bhttps?:\/\/)[^/\s@:]{16,}(?=@)/gi,
	/(?<=\bauthorization: *(?:basic|bearer|token) +)[^\s"']+/gi,
	/(?<=\bauthorization: *)(?!(?:basic|bearer|token|digest|negotiate)\b)[^\s"'$*]{6,}/gi,
	/(?<=(?:^|\s)-(?:u|-user)[ =]["']?[^\s"':]+:)(?!\d+(?:\s|$))[^\s"'$*]+/g,
	/(?<=\b(?:mysql|mariadb)[\w-]*\s(?:[^\n;|&]*\s)?-p)[^\s"'$*]+/g,
	/(?<=(?:^|\s)--?(?:[a-z-]*-)?(?:token|secret|password|passwd|api-?key|access-?key) +["']?)(?![$*-])[^\s"']+/gi,
];
const NAMES = "(?:token|secret|password|passwd|pwd|api[-_]?key|access[-_]?key)";
/** No variable's value, path or call. */
const VALUE = "(?![$*/]|[\\w.]+\\()[^\\s\"',;]{6,}";
/** A value given to such a name. After a space only one with a digit: other words are prose. */
const NAMED = [
	new RegExp(`(${NAMES}(?:=["']?|%3D|["']? *[=:] *["']))${VALUE}`, "gi"),
	new RegExp(`(${NAMES} *[=:] *)(?=[^\\s"',;]*\\d)${VALUE}`, "gi"),
	new RegExp(`(\\b[A-Z_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY) +)(?=[^\\s"',;]*\\d)${VALUE}`, "g"),
];

export const blanked = (text: string): string =>
	NAMED.reduce(
		(left, shape) => left.replace(shape, "$1***"),
		ALONE.reduce((left, shape) => left.replace(shape, "***"), text),
	);
