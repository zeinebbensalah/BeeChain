# BeeChain audit: what was fixed, what was tested, and how the two audit sides compare

Written for: the BeeChain team, to check the audit claims against the code and test results.

Status date: 26 December 2026. The results below come from running the tests in this repo.

## 1. Test status

| Suite | Command | Result |
|---|---|---|
| Simulated ledger (contract rules) | `npm test` | **118 / 118 pass** |
| Real Fabric network (Docker) | `docker compose run --rm client node scenario.js` | **42 / 42 pass** |
| Demo page in Chrome | `node test/demo.mjs` | **12 / 12 pass** |
| Speed, reads, recall, crashes | `node kpi.js ...` | Measured on the current version, see `test/results/` and Phase 3 of the report |

## 2. The 17 findings: fix, location in code, test

Function names refer to `lib/beechain.js`. These are the first corrections; section 4 lists the later ones. "Test" refers to names in `test/scenario.js` (simulated) or `test/fabric/scenario.js` (real network, prefix R).

| ID | Sev. | Weakness | Correction | Test |
|---|---|---|---|---|
| A1 | Critical | Old PASS kept a batch trusted after a later FAIL | Lab results decide together (`_labOk`): after a FAIL, two different labs must record a PASS | T17 |
| A2 | Critical | FAIL on the packaged lot was ignored | The lot and its batches are both checked (`IssueCertificate`, `VerifyProduct`) | T18, R18 |
| A3 | Critical | Non-compliant inspection did not affect trust | The latest inspection is part of the verdict (`_inspectionOk`) | T19 |
| A4 | Critical | Recall missed lot IDs with Arabic characters | Every lot of the batch is found, whatever its name (`_lotsOf`) | T21, R19 |
| A5 | Critical | One organisation could act as several roles | One organization per control body; inside Org1 the role comes from the user certificate (`_role`) | N30–N33, R10–R13 |
| A6 | High | Certificate usable before its start date | Start date and expiry both checked | T20 |
| A7 | High | Batch and lot IDs could collide | One shared existence check (`_newAssetId`) | N17, N18 |
| A8 | High | Batch could be packaged during a pending transfer | Packaging refused while a transfer is pending | N27 |
| A9 | High | Recalled asset could be accepted on arrival | A recalled asset can only be refused | N29, T26 |
| A10 | High | Mistyped receiver could block a transfer forever | Sender-only `CancelTransfer` with a reason | N28, T25 |
| A11 | High | Bad IDs, quantities and dates accepted | `_num`, `_date` and `_text` refuse bad values | N19–N23, X1, X2 |
| A12 | High | Certificate issued for a failed or untested batch | Certificate refused if the lab tests are not passed (`IssueCertificate`) | N24, N25, R3 |
| A13 | High | Demo page had its own copy of the rules | The page runs the real contract | D1–D12 |
| A14 | Medium | A new PASS reopened an empty batch | An empty batch stays PACKAGED | T23 |
| A15 | Medium | Decimal rounding errors (0.3 kg split) | Quantities rounded to the gram (`_kg`) | T22 |
| A16 | Medium | Test clock wrong for certificate case | Test clock set to 2 July 2026 in `test/scenario.js` | T10, T20 |
| A17 | High | Earlier KPI measured in-memory JS, not blockchain | KPIs run on the real Fabric network | Fabric KPI files, run today |

Notes:
- **A16 is a test bug, not a contract vulnerability.** It is counted in the report's 17. Count it separately if you report real contract vulnerabilities.
- The report lists 15 problems: it leaves out A16 and A17, which concern our own tests and measurements.

## 3. Comparison of the two audit sides

The available evidence describes two kinds of work. Neither side has a per-finding log in git history.

| Area | Claude side (our work) | ChatGPT side (coworker's report) |
|---|---|---|
| Focus | Fabric infrastructure: network, certificates, TLS, identities (`network/` folder) | Smart-contract logic and test scenarios (`lib/beechain.js`, `test/`) |
| Evidence in repo | Docker network files, enrolment scripts, real-network scenarios and KPIs | 74 simulated tests at the time of the merge, including X1–X8, the findings and fixes in section 2 |
| Methods | Infrastructure configuration review | Attack-case design, test-first fixes, simulated and real-network runs |
| Can be checked in repo? | Yes, for the network and KPIs | Yes, for the fixes and tests in section 2. Not for who found which finding. |
| Gaps | The demo page and the remaining risks were not tested at first | Report counts A16 as a vulnerability; its numbers (62, 20) were out of date |

What the comparison does and does not show:
- Every claimed fix in the coworker's report that I checked is present in the code and has a test.
- Which assistant found each finding cannot be established from the repo. The report says so too.
- Neither side proves the system is free of vulnerabilities. An independent professional audit is still needed.

## 4. Second part of the audit

After both reviews, the 14 remaining risks (O1 to O14) were treated: 11 corrected, 3 reduced (O5 crash of the lead ordering server, O6 keys and passwords, O7 privacy of quantities). Section S.8 of the report gives each risk, its correction and its proof.

## 5. Network and data audit (team member, with GitHub Copilot)

It tested the version before section 4 and confirmed 8 findings (NWA-01 to NWA-08). In the current version, 6 are corrected and 2 reduced (NWA-01 test client keys, NWA-07 producer data). It also led to a new rule: the dates must follow the order harvest, sampling, packaging (N57 to N60, T38, R37, R38). See section S.11 of the report.

## 6. Users and data audit (Zayneb Ben Salah, with Claude)

It also tested the version before section 4: 11 tests, 6 confirmed findings (UDA-01 to UDA-06). In the current version, 5 are corrected and 1 is reduced (UDA-05, a retailer sees the producer and the apiary, but no quantities). It led to these new rules:

- a PASS needs moisture (at most 20%) and HMF (at most 40 mg/kg), written as numbers
- a laboratory report and a certificate need a real SHA-256 fingerprint
- the honey type is required, and typed descriptions cannot hold HTML code
- the demo page checks the displayed product again after every accepted operation

Tests: N61 to N70, T39, T40, R39 to R42, D11, D12. N61 to N70, D11 and D12 fail on the version just before these rules. The 11 tests of the audit were repeated on the current version. See section S.12 of the report.

## 7. Known limits

- All the servers run on one laptop.
- The contract checks the form of a laboratory result, not the honey: a laboratory can still record false numbers.
- All laboratories share one organization, so its administrator could create two laboratory users.
- Both peers store all the data, including the quantities.
- Writes pause while a new lead ordering server is elected.
- Two laboratories after a FAIL, the 10% loss limit, the moisture and HMF limits and the scope of a recall are our own choices, to be confirmed by experts.
- `npm audit` was last run on 23 December 2026 (no known vulnerability). No static analysis was run.
