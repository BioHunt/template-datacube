#!/usr/bin/env bash
# Regenerate the CWL files of cwl/ from the notebooks of this repository.
#
#   cwl/build.sh                                               # builds the image too
#   IMAGE=ghcr.io/me/eh26-medicane-notebook:1.0 cwl/build.sh   # under another image name
#   SKIP_BUILD=1 cwl/build.sh                                  # only writes the CWL files
#
# Without IMAGE, the CWL files keep the image they already name (cwl/images.txt), a published
# one. An image built here then hides it on this machine: `docker pull` it to get it back.
#
# jupyter-repo2cwl (ipython2cwl) does the work: it builds a Docker image of the repository
# with repo2docker (from environment.yml), turns every notebook that carries "CWL..."
# annotations into a command in that image and a CWL CommandLineTool, and chains the step
# notebooks into a CWL Workflow as workflow.yml says.
#
# Needs Docker running and the ipython2cwl that generates workflows:
#
#   pip install "git+https://github.com/gfenoy/ipython2cwl.git@feature/produce-multiple-cwl"
#
# The image is only built and named here. .github/workflows/cwl-image.yml runs this script
# and publishes the image; the tools then pull it wherever it is not already present.
set -euo pipefail

repo="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
IMAGE="${IMAGE:-$(head -n 1 "$repo/cwl/images.txt")}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

python3 "$repo/cwl/make_steps.py" --check     # the step notebooks follow the final notebook

# A clean copy of the committed state: jupyter-repo2cwl commits into the copy it is given,
# and everything in it ends up in the image, so the large results are left out.
git clone --quiet --depth 1 "file://$repo" "$work/repo"
( cd "$work/repo" && git rm -r --quiet --ignore-unmatch outputs figures dashboard \
      final_notebooks/ianos_support && git -c user.name=cwl -c user.email=cwl@localhost \
      commit --quiet -m "image content" )

mkdir "$work/cwl"
# repo2docker does not rebuild an image whose name already exists locally.
[ -n "${SKIP_BUILD:-}" ] || docker image rm --force "$IMAGE" > /dev/null 2>&1 || true
# repo2docker creates the image user after the person who runs it: use a neutral name.
LOGNAME=jovyan USER=jovyan jupyter-repo2cwl "$work/repo" -o "$work/cwl" \
    --workflow-manifest workflow.yml --docker-pull "$IMAGE" ${SKIP_BUILD:+--skip-build}

# ipython2cwl lets only the owner of the commands execute them, that is, the user id of whoever
# built the image. A CWL runner starts the container as the person who runs it: open them to all.
[ -n "${SKIP_BUILD:-}" ] || docker build --quiet --tag "$IMAGE" - <<EOF
FROM $IMAGE
USER root
RUN chmod -R a+rX /app/cwl/bin
USER jovyan
EOF

cp "$work"/cwl/*.cwl "$work/cwl/images.txt" "$repo/cwl/"
ls -1 "$work/cwl" | sed 's|^|wrote cwl/|'
