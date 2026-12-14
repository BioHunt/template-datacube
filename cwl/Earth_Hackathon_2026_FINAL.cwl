$namespaces:
  s: https://schema.org/
arguments:
- --
baseCommand: /app/cwl/bin/Earth_Hackathon_2026_FINAL
class: CommandLineTool
cwlVersion: v1.1
hints:
  DockerRequirement:
    dockerPull: ghcr.io/jfarduino/eh26-medicane-notebook:8b2bdae755f093b3a2eec0adfdaeaa2884160502
inputs:
  CUBE_LEVEL:
    default: '0'
    inputBinding:
      prefix: --CUBE_LEVEL
    type: string?
  DASK_NUM_WORKERS:
    default: 16
    inputBinding:
      prefix: --DASK_NUM_WORKERS
    type: int?
  DAYS_AFTER:
    default: 7
    inputBinding:
      prefix: --DAYS_AFTER
    type: int?
  DAYS_BEFORE:
    default: 5
    inputBinding:
      prefix: --DAYS_BEFORE
    type: int?
  MAX_DEPTH_M:
    default: 150
    inputBinding:
      prefix: --MAX_DEPTH_M
    type: int?
  PASSING_DAY_RULE:
    default: calendar_day
    inputBinding:
      prefix: --PASSING_DAY_RULE
    type: string?
  STORM_NAME:
    inputBinding:
      prefix: --STORM_NAME
    type: string
  TRACK_CSV:
    inputBinding:
      prefix: --TRACK_CSV
    type: File
outputs:
  alongtrack_profiles:
    outputBinding:
      glob: outputs/*/*_alongtrack_profiles.nc
    type: File
  figures:
    outputBinding:
      glob: outputs/*/figures
    type: Directory
  influence_by_box:
    outputBinding:
      glob: outputs/*/*_influence_by_box.csv
    type: File
  level_maps:
    outputBinding:
      glob: outputs/*/*_level_maps.nc
    type: File
  run_config:
    outputBinding:
      glob: outputs/*/run_config.json
    type: File
  track_clean:
    outputBinding:
      glob: outputs/*/*_track_clean.csv
    type: File
  track_pixels:
    outputBinding:
      glob: outputs/*/*_track_pixels.csv
    type: File
requirements:
  NetworkAccess:
    networkAccess: true
  ResourceRequirement:
    coresMax: 2
    coresMin: 2
    ramMax: 4096
    ramMin: 4096
s:codeRepository: https://github.com/esa-earthcode-hackathon/eh26_mediterreanean-code
s:description: Upper-ocean response to a Medicane along its track, from the ESA 4DMED-Sea
  datacubes
s:keywords:
- medicane
- Mediterranean Sea
- 4DMED-Sea
- air-sea interaction
- EarthCODE
s:license: https://spdx.org/licenses/MIT
s:softwareVersion: 1.0.0
