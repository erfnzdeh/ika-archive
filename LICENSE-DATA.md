# Data license

The code in this repository is under the [MIT license](LICENSE). The data is not code, and has these terms.

## The flight board: CC BY 4.0

This covers `gregorian/`, `jalali/`, `readings/`, and the release files `flights.csv`, `changes.csv` and `*.min.json`.

The flights are published by Imam Khomeini Airport City Company (IKAC) on [ikac.ir](https://www.ikac.ir/). Whatever rights
Pourya Erfanzadeh has in this compilation of them (the readings, the history, the structure and the documentation) are
licensed under [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/). This gives
no rights that belong to IKAC. The project is not affiliated with IKAC.

To give credit, cite the archive as [`CITATION.cff`](CITATION.cff) says, or name it with a link:

> IKA Flight Board Archive, Pourya Erfanzadeh, https://doi.org/10.5281/zenodo.25013375, CC BY 4.0

## The aircraft: the terms of each source

This covers `aircraft/` and the release file `aircraft.csv`. **It is not under CC BY.** The `sources` of each aircraft
name where it came from:

| `sources` | Terms |
|---|---|
| `adsb.lol` | [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/): name the source, and share databases derived from it under the same license |
| `airlabs` | the terms of [AirLabs](https://airlabs.co/) |
| `flightradar24` | the terms of [Flightradar24](https://www.flightradar24.com/) |
| `flightera` | the terms of [Flightera](https://www.flightera.net/) |

If you only want data with an open license, use `flights.csv` and `changes.csv`, or keep the rows of `aircraft.csv` whose
`sources` is exactly `adsb.lol`.
