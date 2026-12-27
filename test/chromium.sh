#!/bin/sh
# The browser of the page tests, which ends with the test process also when that is killed: no hook of its own runs then.
"$TEST_CHROMIUM" "$@" &
browser=$!
trap 'kill "$browser"' TERM INT
while kill -0 "$browser" 2>/dev/null; do
	[ "$(ps -o ppid= -p $$ | tr -d ' ')" = "$PPID" ] || kill "$browser"
	sleep 0.5
done
