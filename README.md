# 🐝 BeeChain

**Verifiable origin and quality of Tunisian honey, on a Hyperledger Fabric blockchain.**

BeeChain follows honey from the beekeeper to the consumer. Each participant records its own step: harvest, transfers, laboratory tests, certificates, packaging, inspections and recalls. The consumer gets one clear answer: **verified** or **not verified**.

![Demo page: lot L1 is verified](docs/demo-verified.png)

## What it does

- **Protects the origin.** Every packaged lot is linked to its honey batches and their apiaries.
- **Detects dilution.** A lot can never weigh more than the honey used to make it.
- **Checks the laboratory.** A PASS needs real measurements. After a FAIL, two different laboratories must confirm a PASS.
- **Controls the certificates.** Only a certifier approved by CTAB can issue one.
- **Recalls quickly.** When INSSPA recalls a batch, every lot that contains this honey is withdrawn.
- **Separates the roles.** Each user can only do the operations of their own role.

## Try the demo (no installation)

1. Download the project: **Code > Download ZIP**, then unzip it.
2. Open `demo/beechain-demo.html` in a browser.
3. Click **Load demo scenario**. Lot `L1` is verified.
4. Choose **INSSPA**, select batch `B1`, set **Recall?** to yes and submit. Lot `L1` is no longer verified.

![After the recall, lot L1 is not verified](docs/demo-recalled.png)

The demo runs the real smart contract, on a ledger simulated in the browser.

## Run the tests

You need [Node.js](https://nodejs.org) 22 or later. The demo page test also needs Google Chrome.

```
npm install
npm test                 # 118 tests of the contract rules
node test/demo.mjs       # 12 tests of the demo page
```

If Chrome is not found, put its path in the `CHROME` environment variable.

## Run the real network

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/), started.

```
cd network
docker compose up -d --build
docker compose logs -f setup       # wait for "BeeChain network ready", then press Ctrl+C
docker compose run --rm --build client node scenario.js        # 42 tests on the network
docker compose run --rm client node kpi.js load                # speed; also: journeys, reads, recall
```

To stop the network and delete its data:

```
docker compose down -v
```

> If you ran an older version of this network, run `docker compose down -v` once before you start. It deletes the old test data.

![The BeeChain network](docs/network.png)

## Results

| Check | Result |
|---|---|
| Contract rules, simulated ledger | 118 / 118 passed |
| Real Fabric network | 42 / 42 passed |
| Demo page | 12 / 12 passed |
| Speed, 100 transactions sent per second | 99 written per second, none failed |
| Consumer check, 50 users at once | 170 ms or less for 95% of the checks |
| Crash of the lead ordering server (3 runs) | Pause of 7 to 20 seconds, no write lost |

Measured on 26 December 2026, on one laptop. The raw results are in `test/results/`.

## Security audit

We audited our own project in several steps: the smart contract, the network, and the users and their data. The problems found, their corrections and the tests that prove them are in the [project report](report/BeeChain_Report.pdf), sections S.1 to S.12. A shorter summary is in [AUDIT-COMPARISON.md](AUDIT-COMPARISON.md).

## Project files

| Folder or file | Content |
|---|---|
| `lib/beechain.js` | The smart contract |
| `demo/` | The demo page |
| `network/` | The Fabric network, in Docker |
| `test/` | All the tests and their results |
| `report/` | The project report and the audit report (Word and PDF) |
| `docs/` | The pictures of this page |
| `AUDIT-COMPARISON.md` | Summary of the audits and corrections |

## Limits

BeeChain is a student project, not ready for real use:

- All the servers run on one machine.
- This is a self-audit. It does not replace a review by independent experts.
- The blockchain proves who recorded what. It cannot check the honey itself, so real sampling and inspections remain necessary.
- Some rules, such as the laboratory limits, must be confirmed by honey experts.

## Team

Yoldez Nouira, Zayneb Ben Salah, Dhouha Lawani
