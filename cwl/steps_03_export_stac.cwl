$namespaces:
  s: https://schema.org/
arguments:
- --
baseCommand: /app/cwl/bin/steps/03_export_stac
class: CommandLineTool
cwlVersion: v1.1
hints:
  DockerRequirement:
    dockerPull: ghcr.io/jfarduino/eh26-medicane-notebook:8b2bdae755f093b3a2eec0adfdaeaa2884160502
inputs:
  STORM_NAME:
    inputBinding:
      prefix: --STORM_NAME
    type: string
  alongtrack_profiles:
    inputBinding:
      prefix: --alongtrack_profiles
    type: File
  figure_files:
    inputBinding:
      prefix: --figure_files
    type: File[]
  influence_by_box:
    inputBinding:
      prefix: --influence_by_box
    type: File
  level_maps:
    inputBinding:
      prefix: --level_maps
    type: File
  run_config:
    inputBinding:
      prefix: --run_config
    type: File
  track_clean:
    inputBinding:
      prefix: --track_clean
    type: File
  track_pixels:
    inputBinding:
      prefix: --track_pixels
    type: File
  track_quicklook:
    inputBinding:
      prefix: --track_quicklook
    type: File
outputs:
  stac_catalog:
    outputBinding:
      glob: stac
    type: Directory
requirements:
  ResourceRequirement:
    coresMax: 1
    coresMin: 1
    ramMax: 1024
    ramMin: 1024
s:codeRepository: https://github.com/esa-earthcode-hackathon/eh26_mediterreanean-code
s:description: Export the products of the Medicane ocean-response analysis as a STAC
  Catalog
s:keywords:
- medicane
- Mediterranean Sea
- 4DMED-Sea
- stac
- export
s:license: https://spdx.org/licenses/MIT
s:softwareVersion: 1.0.0
