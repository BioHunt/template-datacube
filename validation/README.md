# Validation of 4DMED-Sea against in situ observations (Medicane Ianos)

First step of the "validation against in situ observations" outlook: the 4DMED-Sea
reconstruction is compared with Argo profiles around the track of Ianos.

```bash
python validation/validate_insitu.py          # needs the packages of environment.yml (incl. gsw)
```

The Argo download and the collocated 4DMED profiles are cached (`data/insitu/`,
`outputs/ianos/validation/matchups.nc`), so only the first run reads the remote cube
(about one hour). Delete these files to rebuild them.

## Method

| Item | Choice |
|---|---|
| In situ data | Argo core (temperature, salinity) and BGC-Argo (chlorophyll-a), Ifremer ERDDAP |
| Area and period | track bounding box ± 3°, from 21 days before to 21 days after the track (25 Aug – 9 Oct 2020) |
| Quality control | position, pressure, temperature, salinity flags 1–2; adjusted values for delayed-mode profiles; adjusted chlorophyll flags 1, 2, 5, 8 |
| Vertical grid | Argo profiles interpolated on the 4DMED levels (3–150 m, 1 m), no extrapolation, no interpolation across gaps > 15 m |
| Matchup | nearest 1/24° pixel, same calendar day |
| Density | potential density (σ0 + 1000, TEOS-10); it matches the 4DMED `DS3D` convention within 0.02 kg m⁻³ |
| Mixed-layer depth | same criterion as the main notebook (Δρ = 0.03 kg m⁻³ from 10 m), applied to both |
| Storm response | per float: last profile 1–12 days before the closest approach of the storm centre, and the first profile in each of the 0.5–5.5 d and 5.5–10.5 d bins after it. The same difference is taken in the collocated 4DMED profiles |

Result: 451 matchups from 27 floats (398 with salinity, 27 with chlorophyll from 2 floats),
51 before/after pairs from 26 floats.

## Results (3–150 m, 4DMED − Argo)

| Variable | Bias | RMSE | Correlation |
|---|---|---|---|
| Temperature | −0.48 °C | 1.18 °C | 0.97 |
| Salinity | −0.11 | 0.24 | 0.93 |
| Density | +0.04 kg m⁻³ | 0.27 kg m⁻³ | 0.98 |
| Chlorophyll-a | −0.004 mg m⁻³ | 0.058 mg m⁻³ | 0.76 |
| Mixed-layer depth | −3.2 m | 8.4 m | 0.43 |

- **Surface layer**: good agreement (temperature RMSE 0.4–0.5 °C above 15 m).
- **Seasonal thermocline (25–45 m)**: this is where the errors are. Temperature RMSE reaches
  2.5–3 °C with a cold bias of −1.5 to −2.5 °C, larger than the variability of the
  observations: the reconstructed thermocline is too shallow and too smooth.
- **Surface cooling by the storm**: captured, but damped. Within 200 km of the track the
  3–10 m temperature drops by 1.75 °C in Argo and 1.37 °C in 4DMED (correlation 0.82 over
  the pairs, regression slope 0.54). The strongest observed coolings (3–4 °C) are about
  2–2.5 °C in 4DMED.
- **Subsurface response (30–60 m)**: not captured profile by profile. The mean warming is
  similar (+0.6 °C in Argo, +0.5 °C in 4DMED) but the correlation between pairs is 0.2, and
  the observed warming is deeper and stronger than the reconstructed one.
- **Mixed-layer deepening**: underestimated. Near the track, 0–10 days after the passage, the
  4DMED mixed layer is 10 m shallower than observed; the observed deepening (+7 m on
  average) is +3 m in 4DMED, with no correlation between pairs.
- **Chlorophyll**: only two BGC floats. The deep chlorophyll maximum is at the right depth
  (80–100 m) but smoother and weaker than observed; RMSE is close to the variability of the
  observations.

In short: 4DMED-Sea is suitable to describe the surface signature of the Medicane and its
spatial pattern, with an amplitude damped by roughly one quarter to one half. Quantities
that depend on the vertical structure of the thermocline (mixed-layer depth, subsurface
warming, heat redistribution) should be used with caution.

## Limits

- **Independence is not established.** 4DMED-Sea is a neural network trained on in situ
  profiles; some of these floats may have been part of the training set. The errors here
  could therefore be optimistic.
- Nearest-pixel, same-day matchups: sub-daily variability (visible in float 6903784, which
  profiles several times a day) and sub-pixel variability count as errors.
- Floats drift between two profiles (2–60 km), so a before/after difference mixes time and
  space; this affects Argo and 4DMED in the same way.
- One event, one season. Chlorophyll rests on two floats.

## Outputs (`outputs/ianos/validation/`)

`matchups.nc` (Argo and 4DMED profiles on the same grid), `stats_by_depth.csv`,
`stats_summary.csv`, `storm_response_pairs.csv`, and `figures/01…08_*.png`.
