# BeeChain

Traceability of Tunisian honey on Hyperledger Fabric: origin, lab tests, certificates, transfers and recalls.

| Folder | Content |
|---|---|
| `lib/beechain.js` | Smart contract |
| `test/scenario.js` | 62 tests on a simulated ledger |
| `demo/beechain-demo.html` | Demo page, open it in a browser (runs the same contract) |
| `network/` | Real Fabric network in Docker, network tests, KPI measurements and results |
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
This network is a demonstration: its passwords are simple and everything runs on one machine.
