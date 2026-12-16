# EarthCODE Hackathon Project eh26-Mediterranean-code

## Folder Structure

* `final_notebooks` When the team develops shared final notebooks, they can be shared here
* `figures` Figures created along the way and used for the presentation are stored here.
* `outputs` Folder where the final notebook is saving results and figures. 
* `data` Shared dataset can be shared here. Here we added low resolution (1h) and high resolution (5min) track points of Ianos as csv.  
* `cwl` The final notebook as a CWL workflow, generated with `jupyter-repo2cwl`, and `steps`, its step notebooks. See [Reusable workflow (CWL)](#reusable-workflow-cwl).
* `dashboard` Static web dashboard to explore the notebook products in the browser (map, level plots, 3D cube, vertical sections). See [Interactive dashboard](#interactive-dashboard).

*DISCLAIMER*: A good part of the code was made using AI tools which provided a python code that we checked for accuracy and scientific validity.

## Air-sea interactions of extreme events in Mediterranean Sea
## One-line Description
Investigating how the Medicane Ianos affects the physical and biological structure of the Mediterranean upper ocean. 

## Collaborators

| Name                | Role                | Affiliations                |
|---------------------|---------------------|-----------------------------|
| Martin Cornille     | Lead of the project / Deep Ocean Dynamics | ESA, Earth System Science Hub
| Daniele D'armiento  | Medicanes / Atmosphere | CNR-ISAC |
| Chiara Vallortigara | Medicanes / Ocean Dynamics | University of Trieste and Italian National Institute of Oceanography and Geophysics (OGS) |
| Christian Marchese  | Phytoplankton Dynamics / Biophysical Interactions| CNR-ISMAR |
| Julius Pfingsten    | IT / Data Science| Sapienza University of Rome |


## Context
The project aims to investigate the impact of Mediterranean tropical-like cyclones (Medicanes) on the physical and biological structure of the upper ocean using Python and datacubes developed within the ESA-funded 4DMED-Sea project. Medicane Ianos, which affected the central Mediterranean Sea, is selected as a case study.  
High-resolution cyclone trajectory data, including longitude, latitude, atmospheric pressure, and timestamps at 5-minute intervals, will be mapped onto the 4DMED-Sea spatial grid to extract spatially and temporally collocated surface values and vertical profiles.
By integrating the cyclone trajectory with four-dimensional oceanographic fields (longitude, latitude, depth, and time), the analysis will characterize the evolution of temperature, salinity, density, and chlorophyll-a concentration before, during, and after the Medicane passage. Particular emphasis will be placed on changes in mixed-layer depth, water-column stratification, and the vertical distribution of chlorophyll-a along the storm trajectory.

## Scientific Background
Tropical cyclones can substantially modify the vertical structure of the upper ocean through intense wind-driven mixing and upwelling, leading to mixed-layer deepening, reduced stratification, and the redistribution of heat, nutrients, and phytoplankton. Under certain conditions, nutrient entrainment into the euphotic layer can stimulate phytoplankton growth and enhance primary production. The magnitude and timing of this response depend on storm characteristics, pre-existing oceanographic conditions, and the interplay between nutrient availability and light limitation.

## Goals
The main goal is to visualize changes in the water column, to investigate how the Medicane Ianos can affect the physical and biological structure of the Mediterranean upper ocean. By combining the storm trajectory with four-dimensional fields from 4DMED-Sea, we will follow the evolution of temperature, salinity, density and chlorophyll before, during and after the event.

## Datasets
Ianos track every 5 minutes was obtained from the DeMeTra project  
Physical and biogeochemical variables were obtained from the ESA-funded project 4DMED-Sea, with datasets accessible through the following link: https://opensciencedata.esa.int/products/4dmed-t-s-geo-a-150/collection.

## Workflow/Roadmap

1. Medicane selection and trajectory definition – Select a Medicane and define its spatiotemporal trajectory.  
2. 4DMED-Sea data subsetting and integration – Select the required variables and integrate them into a single 4D datacube (longitude, latitude, depth, time) encompassing the Medicane trajectory.  
3. Along-track data extraction – Map the Medicane trajectory onto the 4DMED-Sea grid and extract spatially and temporally collocated surface values and vertical profiles.
4. Data visualization and analysis – Reconstruct along-track vertical sections and investigate the physical and biogeochemical responses of the water column to the Medicane passage.

## Results/Findings
- Our study shows a different way of analysing Medicane Ianos impact using 4DMED-Sea datacube
- Mediterranean sea surface temperature response that is observed agrees with what is generally observed during the occurrence of a severe storm: surface cooling and subsurface warming
- Biomass increases at the surface (indexed by chlorophyll-a) as a consequence of water column mixing and increase in nutrient availability  
- The use of AI tools helped obtain faster results but still needs some fine tuning and supervision to what concerns generating outputs (both code and visualization)
- The analysis of additional variables available in the datacube would provide a more comprehensive assessment of the interplay between Medicane occurrence and upper-ocean dynamics, enhancing our understanding of the physical and biogeochemical processes involved.

## Reusable workflow (CWL)

The final notebook of the hackathon is `Earth_Hackathon_2026_FINAL.ipynb`. Its copy `Earth_Hackathon_2026_FINAL_for_cwl.ipynb`, which only adds the CWL annotations of its inputs and outputs, can also be run as a [CWL](https://www.commonwl.org/) workflow, with the storm track and the main parameters as inputs. As in [GeoLabs/KindGrove](https://github.com/GeoLabs/KindGrove/tree/feature/step-notebooks), the `_for_cwl.ipynb` suffix marks the notebooks of the root that become CWL tools. The CWL is generated from the notebook itself by `jupyter-repo2cwl` (repo2docker + ipython2cwl), so the notebook remains the single source of the analysis: its cells are cut into two step notebooks (`steps/`: extraction, then figures) that `workflow.yml` chains, followed by a third step that returns all the products as one [STAC](https://stacspec.org/) Catalog. A variant of the extraction step, `steps/01_extract_geozarr.ipynb`, writes all the products into one GeoZarr store instead. Each release (`v1.0.0`, ...) publishes the Docker image under its version and attaches the CWL files to the GitHub Release. See [cwl/README.md](cwl/README.md).

```bash
cwltool --outdir results/ianos "cwl/medicane-ocean-response.cwl#medicane-ocean-response" cwl/jobs/ianos.yml
```

## Interactive dashboard

The `dashboard` folder contains a static web app (plain HTML/JavaScript, no build step, no server-side code) to explore the 4DMED-Sea fields along the storm track. It reads the products that Section 1.4 of the notebook writes to `outputs/<storm>/`.

### Run it

```bash
# 1. convert the notebook products of a storm into the files read by the browser
#    (needs xarray, netcdf4, pandas; all in environment.yml)
python dashboard/export_data.py outputs/ianos

# 2. serve the folder and open http://localhost:8000
python -m http.server -d dashboard 8000
```

The exported data for Ianos are already in `dashboard/data/ianos` (28 MB), so step 1 is only needed after re-running the notebook or for another storm.

Optional: `python dashboard/export_cube.py outputs/ianos` downloads every depth level (3–150 m) from the remote datacube (a few GB of transfer) and enables a movable depth slice in the 3D view. Exporting a second storm (`python dashboard/export_data.py outputs/<storm>`) adds a storm selector to the header.

### The interface

| Area | What it shows | How to use it |
|---|---|---|
| **Layers** (left panel) | Variables (temperature, salinity, density, chlorophyll, geostrophic speed), the depth levels, value or change since the first date, the averaging box (1, 9 or 25 pixels) and the selected pixel | Tick a variable to add it to the level plots and sections; click its name to show it on the map |
| **Map** tab | The selected 4DMED field over OpenStreetMap, the storm track, the storm position (cross), the selected pixel and its averaging box | Click to select the nearest track pixel; the status bar gives the value under the cursor |
| **Level plots** tab | One small map per selected variable and depth level | Compare variables and depths side by side for the same date |
| **3D cube** tab | The exported depth levels (3–100 m) as stacked layers, with the along-track section as a vertical curtain; the mixed-layer depth, the storm position and the pixels crossed that day are drawn on the section | Drag to rotate, scroll to zoom, click the section to select a pixel; sliders set layer opacity and vertical stretch |
| **Validation** tab | 4DMED-Sea against in situ Argo profiles: error statistics by depth, the selected Argo profile against the collocated 4DMED-Sea profile, and the change after − before the storm in both. See [validation/README.md](validation/README.md) | Choose a float or click an Argo point on the map; choose which profiles enter the statistics |
| **Vertical sections** (right panel) | Three sections per variable: along the track on the selected date, time evolution at the selected pixel, and along the track with each profile taken on its passage day | White solid line = mixed-layer depth; white dotted line (chlorophyll) = deep chlorophyll maximum |
| **Bottom bar** | A player for the 4DMED date and a player for the track time | Play or drag; when locked, the date follows the storm along its track |

All views are linked: changing the date, the track time, the pixel or the averaging box updates the map, the cube and the sections together.

The exported values are quantised on 4095 levels between each variable's minimum and maximum, so the dashboard is a display product and not a data archive. More details on the file formats are in [dashboard/README.md](dashboard/README.md).

## Outlooks 
- Validation against in situ observations: comparing our results with available measurements to assess the accuracy and suitability of 4DMED-Sea for investigating ocean responses to extreme events. A first comparison with Argo profiles around Ianos is in `validation` (see [validation/README.md](validation/README.md)) and in the Validation tab of the dashboard. Next steps are to establish the independence of the floats from the 4DMED-Sea training set and to add other observations and storms.
- A reusable workflow: transforming our notebook into a Common Workflow Language (CWL) workflow, allowing others to reproduce the analysis using a different storm track and time window.
- An interactive dashboard: a first version is available in `dashboard` (see [Interactive dashboard](#interactive-dashboard)). Next steps are to host it online and to add other storms.


## References
Cyclone track from:  
- Flaounas, E., Aragão, L., Bernini, L., Dafis, S., Doiteau, B., Flocas, H., Gray, S. L., Karwat, A., Kouroutzoglou, J., Lionello, P., Miglietta, M. M., Pantillon, F., Pasquero, C., Patlakas, P., Picornell, M. Á., Porcù, F., Priestley, M. D. K., Reale, M., Roberts, M. J., Saaroni, H., Sandler, D., Scoccimarro, E., Sprenger, M., and Ziv, B.: A composite approach to produce reference datasets for extratropical cyclone tracks: application to Mediterranean cyclones, Weather Clim. Dynam., 4, 639–661, https://doi.org/10.5194/wcd-4-639-2023, 2023  
- D’Armiento, D.; Sebastianelli, S.; D’Adderio, L.P.; Sanò, P.; Casella, D.; Panegrossi, G. Detection and Tracking of Medicanes Through DeMeTrA Self-Supervised Vision Transformer. Remote Sens. 2026, 18, 2659. https://doi.org/10.3390/rs18162659

Ocean‐atmosphere dynamics of Medicane Ianos:
- Brumer, S. E., Pantillon, F., Pianezze, J., Le Péru‐Morvan, Y., Ragu‐Fonta, M., Grand, L., et al. (2026). On the tropical nature of an intense Mediterranean cyclone in the ocean‐atmosphere system. Journal of Geophysical Research: Atmospheres, 131, e2025JD046105. https://doi.org/10.1029/2025JD046105

4DMED-Sea datacube:  
- Sammartino, M., and Buongiorno Nardelli, B., 2024: ESA 4DMED-Sea - Neural network reconstruction of 3D Mediterranean bio-physical fields from surface observations at 1/24 deg [Dataset], Istituto di Scienze Marine, Consiglio Nazionale delle Ricerche (ISMAR-CNR). https://doi.org/10.25423/cmcc/4dmedsea_biophys_rep_3d

Temperature response:  
- Zhang, H., He, H., Zhang, WZ. et al. Upper ocean response to tropical cyclones: a review. Geosci. Lett. 8, 1 (2021). https://doi.org/10.1186/s40562-020-00170-8
