#!/usr/bin/env bash
# Store the CWL files of cwl/ on the branch `cwl-published`, where they keep a fixed address:
#
#   https://raw.githubusercontent.com/<owner>/<repo>/cwl-published/<folder>/<file>.cwl
#
# There is one folder per branch or tag of the repository (main/, v1.0.0/, ...; the "/" of a
# branch name becomes "-"), holding the files of its last build, and one commit per build.
#
#   IMAGE=ghcr.io/me/eh26-medicane-notebook:<tag> REF_NAME=main cwl/publish.sh
#
# Run by .github/workflows/cwl-image.yml once the image IMAGE is on the registry. Refuses CWL
# files that refer to another image, such as the committed ones, which name an earlier build.
set -euo pipefail

: "${IMAGE:?the published image, name:tag}" "${REF_NAME:?the branch or tag that was built}"
branch=cwl-published
folder="${REF_NAME//\//-}"
repo="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
source_sha="$(git -C "$repo" rev-parse HEAD)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Every tool that runs in our image must name exactly the image that was published.
used="$(grep -h 'dockerPull:' "$repo"/cwl/*.cwl | sed 's/.*dockerPull: *//' \
        | grep -F "${IMAGE%:*}:" | sort -u || true)"
if [ "$used" != "$IMAGE" ]; then
  printf 'the CWL files must refer to %s, they refer to:\n%s\n' "$IMAGE" "${used:-(no such image)}" >&2
  exit 1
fi

mkdir -p "$work/out/$folder"
cp "$repo"/cwl/*.cwl "$repo/cwl/images.txt" "$work/out/$folder/"
[ ! -f "$repo/cwl/image-digest.txt" ] || cp "$repo/cwl/image-digest.txt" "$work/out/$folder/"
cat > "$work/out/README.md" <<'README'
# Published CWL files

Written by the GitHub Action `cwl-image.yml` (`cwl/publish.sh`): do not edit this branch.

One folder per branch or tag of the repository, with the CWL files of its last build. They
refer to the Docker image published by that same build, by its exact tag (`images.txt`), not to
`latest`. Earlier builds are in the history of this branch, one commit each.

See `cwl/README.md` on the source branch for the inputs, the outputs and how to run them.
README

# Commit on top of the branch without checking it out: a separate index, and a work tree that
# only holds the folder to replace.
GIT_DIR="$(git -C "$repo" rev-parse --absolute-git-dir)"
export GIT_DIR GIT_WORK_TREE="$work/out" GIT_INDEX_FILE="$work/index"
export GIT_AUTHOR_NAME="github-actions[bot]" GIT_COMMITTER_NAME="github-actions[bot]"
export GIT_AUTHOR_EMAIL="41898282+github-actions[bot]@users.noreply.github.com"
export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
cd "$work/out"

for attempt in 1 2 3 4 5; do
  rm -f "$GIT_INDEX_FILE"
  parent="$(git ls-remote origin "refs/heads/$branch" | cut -f1)"
  if [ -n "$parent" ]; then
    git fetch --quiet --depth 1 origin "$parent"
    git read-tree "$parent"
  fi
  git add --all --force README.md "$folder"
  tree="$(git write-tree)"
  if [ -n "$parent" ] && [ "$tree" = "$(git rev-parse "$parent^{tree}")" ]; then
    echo "$branch/$folder is already up to date"
    exit 0
  fi
  commit="$(git commit-tree "$tree" ${parent:+-p "$parent"} \
            -m "CWL of $REF_NAME at ${source_sha:0:7}" -m "Image: $IMAGE")"
  if git push --quiet origin "$commit:refs/heads/$branch"; then
    echo "stored the CWL files in $branch/$folder"
    exit 0
  fi
  echo "push refused (attempt $attempt): another build may have pushed first" >&2
  sleep $((attempt * 2))
done
exit 1
