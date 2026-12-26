# BeeChain

Traceability of Tunisian honey on Hyperledger Fabric: origin, lab tests, certificates, transfers and recalls.

| Folder | Content |
|---|---|
| `lib/beechain.js` | Smart contract |
| `test/scenario.js` | 118 tests on a simulated ledger (`npm test`) |
| `test/demo.mjs` | 12 tests of the demo page in Chrome (`node test/demo.mjs`) |
| `test/fabric/` | Tests and KPI measurements on the real Fabric network (run in Docker) |
| `test/results/` | All test and KPI result files |
| `demo/beechain-demo.html` | Demo page, open it in a browser (runs the same contract) |
| `network/` | Real Fabric network in Docker |
| `report/` | Project report and audit report (Word and PDF) |

## Run the tests
```
npm install
npm test
```

## Run the real network (Docker Desktop must be running)
```
cd network
docker compose up -d --build
docker compose logs -f setup          # wait for "BeeChain network ready", then Ctrl+C
docker compose run --rm --build client node scenario.js
docker compose run --rm client node kpi.js load     # or journeys, reads, recall
docker compose down -v                # stop and delete the network
```
If you ran an older version of the network, run `docker compose down -v` once before `up`.

This network is a demonstration: everything runs on one machine.
