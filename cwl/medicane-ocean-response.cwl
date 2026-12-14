cwlVersion: v1.2
$namespaces:
  s: https://schema.org/
s:softwareVersion: 1.0.0
s:keywords:
- medicane
- Mediterranean Sea
- 4DMED-Sea
- air-sea interaction
- EarthCODE
s:codeRepository: https://github.com/esa-earthcode-hackathon/eh26_mediterreanean-code
s:license: https://spdx.org/licenses/MIT
$graph:
- class: Workflow
  id: medicane-ocean-response
  label: Upper-ocean response to a Medicane along its track (ESA 4DMED-Sea)
  doc: |
    Follows the track of a Mediterranean tropical-like cyclone (Medicane) through the ESA
    4DMED-Sea four-dimensional fields (1/24 degree, daily, 3-150 m) and shows how the upper
    ocean changed before, during and after the storm: temperature, salinity, density,
    chlorophyll-a and geostrophic currents, with mixed-layer depth, stratification and
    chlorophyll-maximum diagnostics.
    extract (track -> grid, extraction, diagnostics, products) -> figures (static figures).
    Both steps are cells of the notebook Earth_Hackathon_2026_FINAL.ipynb.
  inputs:
    STORM_NAME:
      type: string
    TRACK_CSV:
      type: File
    CUBE_LEVEL:
      type: string?
      default: '0'
    DAYS_BEFORE:
      type: int?
      default: 5
    DAYS_AFTER:
      type: int?
      default: 7
    MAX_DEPTH_M:
      type: int?
      default: 150
    PASSING_DAY_RULE:
      type: string?
      default: calendar_day
    DASK_NUM_WORKERS:
      type: int?
      default: 16
  outputs:
    alongtrack_profiles:
      type: File
      label: Along-track profiles
      doc: 4DMED-Sea profiles and diagnostics collocated along the storm track (NetCDF)
      outputSource: extract/alongtrack_profiles
    level_maps:
      type: File
      label: Level maps
      doc: Maps around the track at fixed depths (NetCDF)
      outputSource: extract/level_maps
    track_clean:
      type: File
      label: Cleaned track
      doc: The input track, cleaned (CSV)
      outputSource: extract/track_clean
    track_pixels:
      type: File
      label: Track pixels
      doc: Grid cells crossed by the storm centre, with distance and passage time
        (CSV)
      outputSource: extract/track_pixels
    run_config:
      type: File
      label: Run configuration
      doc: Every parameter of the run (JSON)
      outputSource: extract/run_config
    track_quicklook:
      type: File
      label: Track quicklook
      doc: Map of the track, the track pixels and the averaging box (PNG)
      outputSource: extract/track_quicklook
    influence_by_box:
      type: File
      label: Influence by averaging box
      doc: Mean storm-induced change for each averaging box (CSV)
      outputSource: figures/influence_by_box
    figures:
      type: Directory
      label: Figures
      doc: Static figures of the vertical cross-sections (PNG, PDF)
      outputSource: figures/figures
  steps:
    extract:
      run: '#extract'
      in:
        STORM_NAME: STORM_NAME
        TRACK_CSV: TRACK_CSV
        CUBE_LEVEL: CUBE_LEVEL
        DAYS_BEFORE: DAYS_BEFORE
        DAYS_AFTER: DAYS_AFTER
        MAX_DEPTH_M: MAX_DEPTH_M
        PASSING_DAY_RULE: PASSING_DAY_RULE
        DASK_NUM_WORKERS: DASK_NUM_WORKERS
      out:
      - alongtrack_profiles
      - level_maps
      - track_clean
      - track_pixels
      - run_config
      - track_quicklook
    figures:
      run: '#figures'
      in:
        STORM_NAME: STORM_NAME
        TRACK_CSV: TRACK_CSV
        CUBE_LEVEL: CUBE_LEVEL
        DAYS_BEFORE: DAYS_BEFORE
        DAYS_AFTER: DAYS_AFTER
        MAX_DEPTH_M: MAX_DEPTH_M
        PASSING_DAY_RULE: PASSING_DAY_RULE
        DASK_NUM_WORKERS: DASK_NUM_WORKERS
        alongtrack_profiles: extract/alongtrack_profiles
        track_clean: extract/track_clean
      out:
      - influence_by_box
      - figures
- class: CommandLineTool
  id: extract
  baseCommand: /app/cwl/bin/steps/01_extract
  hints:
    DockerRequirement:
      dockerPull: ghcr.io/jfarduino/eh26-medicane-notebook:latest
  arguments:
  - --
  inputs:
    STORM_NAME:
      type: string
      inputBinding:
        prefix: --STORM_NAME
    TRACK_CSV:
      type: File
      inputBinding:
        prefix: --TRACK_CSV
    CUBE_LEVEL:
      type: string?
      inputBinding:
        prefix: --CUBE_LEVEL
      default: '0'
    DAYS_BEFORE:
      type: int?
      inputBinding:
        prefix: --DAYS_BEFORE
      default: 5
    DAYS_AFTER:
      type: int?
      inputBinding:
        prefix: --DAYS_AFTER
      default: 7
    MAX_DEPTH_M:
      type: int?
      inputBinding:
        prefix: --MAX_DEPTH_M
      default: 150
    PASSING_DAY_RULE:
      type: string?
      inputBinding:
        prefix: --PASSING_DAY_RULE
      default: calendar_day
    DASK_NUM_WORKERS:
      type: int?
      inputBinding:
        prefix: --DASK_NUM_WORKERS
      default: 16
  outputs:
    alongtrack_profiles:
      type: File
      outputBinding:
        glob: outputs/*/*_alongtrack_profiles.nc
    level_maps:
      type: File
      outputBinding:
        glob: outputs/*/*_level_maps.nc
    track_clean:
      type: File
      outputBinding:
        glob: outputs/*/*_track_clean.csv
    track_pixels:
      type: File
      outputBinding:
        glob: outputs/*/*_track_pixels.csv
    run_config:
      type: File
      outputBinding:
        glob: outputs/*/run_config.json
    track_quicklook:
      type: File
      outputBinding:
        glob: outputs/*/figures/00_track_pixels.png
  requirements:
    NetworkAccess:
      networkAccess: true
    ResourceRequirement:
      coresMin: 2
      ramMin: 8192
  s:softwareVersion: 1.0.0
  s:keywords:
  - medicane
  - Mediterranean Sea
  - 4DMED-Sea
  - air-sea interaction
  - EarthCODE
  s:codeRepository: https://github.com/esa-earthcode-hackathon/eh26_mediterreanean-code
  s:license: https://spdx.org/licenses/MIT
  s:description: Upper-ocean response to a Medicane along its track, from the ESA
    4DMED-Sea datacubes
- class: CommandLineTool
  id: figures
  baseCommand: /app/cwl/bin/steps/02_figures
  hints:
    DockerRequirement:
      dockerPull: ghcr.io/jfarduino/eh26-medicane-notebook:latest
  arguments:
  - --
  inputs:
    STORM_NAME:
      type: string
      inputBinding:
        prefix: --STORM_NAME
    TRACK_CSV:
      type: File
      inputBinding:
        prefix: --TRACK_CSV
    CUBE_LEVEL:
      type: string?
      inputBinding:
        prefix: --CUBE_LEVEL
      default: '0'
    DAYS_BEFORE:
      type: int?
      inputBinding:
        prefix: --DAYS_BEFORE
      default: 5
    DAYS_AFTER:
      type: int?
      inputBinding:
        prefix: --DAYS_AFTER
      default: 7
    MAX_DEPTH_M:
      type: int?
      inputBinding:
        prefix: --MAX_DEPTH_M
      default: 150
    PASSING_DAY_RULE:
      type: string?
      inputBinding:
        prefix: --PASSING_DAY_RULE
      default: calendar_day
    DASK_NUM_WORKERS:
      type: int?
      inputBinding:
        prefix: --DASK_NUM_WORKERS
      default: 16
    alongtrack_profiles:
      type: File
      inputBinding:
        prefix: --alongtrack_profiles
    track_clean:
      type: File
      inputBinding:
        prefix: --track_clean
  outputs:
    influence_by_box:
      type: File
      outputBinding:
        glob: outputs/*/*_influence_by_box.csv
    figures:
      type: Directory
      outputBinding:
        glob: outputs/*/figures
  requirements:
    NetworkAccess:
      networkAccess: true
    ResourceRequirement:
      coresMin: 2
      ramMin: 8192
  s:softwareVersion: 1.0.0
  s:keywords:
  - medicane
  - Mediterranean Sea
  - 4DMED-Sea
  - air-sea interaction
  - EarthCODE
  s:codeRepository: https://github.com/esa-earthcode-hackathon/eh26_mediterreanean-code
  s:license: https://spdx.org/licenses/MIT
  s:description: Upper-ocean response to a Medicane along its track, from the ESA
    4DMED-Sea datacubes
