# BeeChain – Live Fabric Security and Functional Tests

**Test date:** 26 December 2026  
**Project:** BeeChain – Hyperledger Fabric  
**Channel:** `honey`  
**Chaincode:** `beechain`  
**Branch:** `feature/beechain-live-security-tests`

## 1. Objective

This report documents additional manual tests performed against the running BeeChain Hyperledger Fabric network. The purpose was to verify important business rules, access restrictions, state transitions, and certificate-based trust verification using actual network transactions.

These tests complement the existing automated test suites. They are recorded separately and should not be counted as part of the existing 62 unit/scenario tests or the 20 real-network scenario tests.

## 2. Test environment and network setup

The Fabric network was rebuilt using Docker Compose.

Commands executed:

```powershell
docker compose down -v
docker compose up -d --build
docker compose logs -f setup
>> 
>> The setup logs confirmed that:
>> 
>> - The channel genesis block was generated.
>> - The channel `honey` was created.
>> - The `beechain` chaincode was committed.
>> - Both organizations approved the chaincode definition:
>>   - `Org1MSP`
>>   - `Org2MSP`
>> - The setup reported: `BeeChain network ready`.
>> 
>> ## 3. Manual test results
>> 
>> | Test | Action | Observed result | Assessment |
>> |---|---|---|---|
>> | M01 | Create a batch with valid data | Accepted | Expected behavior |
>> | M02 | Create a batch with an HTML-like value in `honeyType` | Accepted | Input-validation observation |
>> | M03 | Record a laboratory PASS result | Accepted | Expected behavior |
>> | M04 | Record a laboratory FAIL result | Accepted | Expected behavior |
>> | M05 | Retailer reads provenance after FAIL | `FAILED_TEST` | Expected behavior |
>> | M06 | Record a later laboratory PASS result | Accepted | Expected behavior |
>> | M07 | Retailer reads provenance after later PASS | `TESTED` | Expected behavior |
>> | M08 | Create a batch with negative quantity | Refused: `quantityKg must be a number > 0` | Expected protection |
>> | M09 | Create a batch using an existing batch ID | Refused: `EXISTS: batch TEST1` | Expected protection |
>> | M10 | Retailer attempts to record a laboratory test | Refused: `ACCESS_DENIED` | Expected protection |
>> | M11 | Publish approved CTAB body, issue certificate C-TEST, verify product | `trusted = true` | Expected behavior |
>> | M12 | Record a laboratory PASS result for another batch | Accepted | Expected behavior |
>> 
>> ## 4. Detailed observations
>> 
>> ### 4.1 Laboratory status transitions
>> 
>> The tests demonstrated that laboratory results affect the batch provenance status.
>> 
>> Observed sequence for batch `TEST1`:
>> 
>> 1. A laboratory PASS result was recorded.
>> 2. A subsequent FAIL result was recorded.
>> 3. The retailer's provenance query returned `FAILED_TEST`.
>> 4. A later PASS result was recorded.
>> 5. The provenance query then returned `TESTED`.
>> 
>> This demonstrates that the observed status changed in response to later laboratory results.
>> 
>> **Business-rule consideration:** The project should clearly define whether the latest laboratory result supersedes previous results or whether any historical FAIL must permanently prevent certification.
>> 
>> ### 4.2 Input validation observation
>> 
>> A batch containing the HTML-like value `<b>hello</b>` in the `honeyType` field was accepted.
>> 
>> This is an input-validation observation that deserves further investigation.
>> 
>> Acceptance of HTML-like text does **not** prove that the application is vulnerable to Cross-Site Scripting (XSS). An XSS vulnerability would require the value to reach a browser or another executable context without appropriate output encoding or sanitization.
>> 
>> Recommended checks:
>> 
>> - Determine whether `honeyType` should accept only predefined honey categories.
>> - Apply allow-list validation if the field is intended to contain a restricted set of values.
>> - Ensure applications displaying this field encode untrusted data appropriately.
>> - Test the actual user interface or API consumer before classifying this as XSS.
>> 
>> ### 4.3 Quantity validation
>> 
>> A batch creation request using a negative quantity was rejected with:
>> 
>> `INVALID: quantityKg must be a number > 0`
>> 
>> This confirms that the tested transaction enforced a positive-quantity requirement.
>> 
>> ### 4.4 Duplicate identifier protection
>> 
>> A second attempt to create batch `TEST1` was rejected with:
>> 
>> `EXISTS: batch TEST1`
>> 
>> This confirms that the tested operation prevented reuse of an existing batch identifier.
>> 
>> ### 4.5 Role-based access control
>> 
>> A retailer-role user attempted to execute `RecordLabTest`.
>> 
>> The transaction was rejected with:
>> 
>> `ACCESS_DENIED: Org1MSP user with role RetailerMSP cannot perform this action`
>> 
>> This demonstrates that the tested operation enforced a role restriction.
>> 
>> ### 4.6 Certificate verification
>> 
>> The manual workflow published an approved CTAB body, issued certificate `C-TEST`, and verified the associated product.
>> 
>> The verification returned:
>> 
>> `trusted = true`
>> 
>> This confirms that the tested certificate workflow produced a trusted result under the conditions of this test.
>> 
>> ## 5. Existing automated test evidence
>> 
>> ### 5.1 Automated test suite
>> 
>> The existing `test-results.json` records:
>> 
>> | Metric | Result |
>> |---|---:|
>> | Passed tests | 62 |
>> | Total tests | 62 |
>> | Invocations | 121 |
>> | State reads | 301 |
>> | State writes | 156 |
>> | Mean execution time | 0.145 ms |
>> | 95th percentile | 0.24 ms |
>> 
>> ### 5.2 Real Fabric network scenario
>> 
>> The existing `network/results/scenario.json` records a run dated 23 December 2026:
>> 
>> | Metric | Result |
>> |---|---:|
>> | Passed scenarios | 20 |
>> | Total scenarios | 20 |
>> 
>> These scenarios include role restrictions, endorsement policy enforcement, concurrent stock operations, organization consistency, laboratory status changes, and recall propagation.
>> 
>> These results are separate from the additional manual tests documented in this report.
>> 
>> ## 6. Security observations and limitations
>> 
>> The tests provide evidence of several implemented protections:
>> 
>> - Positive quantity validation.
>> - Duplicate batch identifier prevention.
>> - Role-based restrictions on laboratory operations.
>> - Laboratory status changes reflected in provenance.
>> - Certificate-based trust verification.
>> - Existing real-network tests for endorsement and concurrency behavior.
>> 
>> The HTML-like input acceptance should be investigated as an input-validation issue. It must not be reported as a confirmed XSS vulnerability without testing how the value is consumed and displayed.
>> 
>> These tests do not constitute a complete penetration test. In particular, they do not establish that every chaincode function, browser-facing component, identity configuration, or network deployment is secure.
>> 
>> ## 7. Conclusion
>> 
>> The additional manual tests confirmed several important BeeChain behaviors on the running Hyperledger Fabric network. Valid batch operations and laboratory transactions were accepted, while negative quantities, duplicate identifiers, and unauthorized retailer actions were rejected. Laboratory status changes were reflected in provenance, and the certificate verification workflow returned a trusted result.
>> 
>> The HTML-like input accepted in the `honeyType` field is an important validation observation that requires further investigation. It is not sufficient evidence of an exploitable XSS vulnerability.
>> 
>> Together with the existing 62 automated tests and 20 real-network scenarios, these manual tests provide additional evidence of the project's functional behavior and implemented security controls. Further testing is still required before making broader claims about the system's security.
>> 
