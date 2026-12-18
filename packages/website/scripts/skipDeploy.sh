#!/usr/bin/env bash
# Netlify's `ignore` command. Exit 0 skips the build, and any other exit runs it,
# so whatever goes wrong here ends in a build.
#
# A pull request is compared with where it left master, and production with the
# commit the live site names. Netlify's own `CACHED_COMMIT_REF` can be a commit
# that only a preview built, so production could miss a change.

# What the site is built from. `tests/deploy.spec.ts` checks it for gaps.
INPUTS=(
	packages/website/src
	packages/website/public
	packages/website/astro.config.ts
	packages/website/package.json
	packages/website/tsconfig.json
	packages/website/scripts/checkLinks.ts
	packages/website/scripts/libraryManifest.ts
	packages/cli/package.json
	packages/cli/src/commands.ts
	packages/vscode-extension/package.json
	packages/vscode-extension/syntaxes/essence.tmLanguage.json
	bun.lock
	netlify.toml
)

build() {
	echo "Building: $1."
	exit 1
}

commit="${COMMIT_REF:-HEAD}"

if [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
	git fetch --quiet --unshallow origin || build "the history is incomplete"
fi

if [ "$PULL_REQUEST" = "true" ]; then
	git fetch --quiet origin master || build "master can not be read"
	base="$(git merge-base FETCH_HEAD "$commit")" || build "the branch shares no commit with master"
else
	live="${LIVE_COMMIT_URL:-https://essencelang.org/commit.txt}"
	base="$(curl --fail --silent --show-error --max-time 10 "$live")" || build "the live commit can not be read"
	[[ "$base" =~ ^[0-9a-f]{40}$ ]] || build "the live site names no commit"
fi

git diff --quiet "$base" "$commit" -- "${INPUTS[@]}" || build "the site differs from $base"

echo "Skipping: the site is the same as at $base."
