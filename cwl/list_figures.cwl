#!/usr/bin/env cwl-runner
# Turns the folder of figures written by the `figures` step into a list of files, the form
# in which a notebook tool can take them (ipython2cwl has file inputs, not folder inputs).
# CWL only, no notebook: referenced with `run:` in workflow.yml.
cwlVersion: v1.2
class: CommandLineTool
id: list_figures
label: List the figures
doc: Copies the files of the figures folder and returns them as a list.
baseCommand: sh
arguments:
  - -c
  - cp "$0"/*.png "$0"/*.pdf . 2>/dev/null; ls
  - $(inputs.figures.path)
requirements:
  ResourceRequirement:
    coresMin: 1
    coresMax: 1
    ramMin: 512
    ramMax: 512
hints:
  DockerRequirement:
    dockerPull: alpine:3.22.2
inputs:
  figures:
    type: Directory
    label: Figures
    doc: Folder of the static figures (PNG, PDF)
outputs:
  figure_files:
    type: File[]
    outputBinding:
      glob: ["*.png", "*.pdf"]
