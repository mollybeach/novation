# Architecture

```mermaid
flowchart LR
    UI[Dashboard<br>React, TypeScript] -->|JSON Ledger API| P[Canton participant node]
    P --- C[Daml contracts]
    P -->|encrypted views| S[Synchronizer<br>orders and confirms]
```

The dashboard has no backend or database. It reads contracts and transactions from the ledger as one party at a time, so what a party sees on screen is what the ledger gave that party.

## Decisions

**Both legs move in one choice.** `Instruction_Settle` checks the sign-off, moves the bonds, moves the cash and writes the receipt. A failed check in any of them undoes all of them, so nobody delivers without being paid.

**Eligibility is checked on the asset, not in the workflow.** `Asset_Transfer` and `Issuance_Accept` both apply the issuer's rules. A new workflow built on top can't skip them.

**Locks name their trade and expire.** A holding set aside for one trade can't be used by another. If a counterparty disappears, the owner takes the holding back once the lock runs out, without needing anyone's agreement.

**The attestation and the credential are separate.** A credential says who an investor is and lasts a year. An attestation covers one trade. Revoking a credential stops a trade that was already approved.

**Documents stay off the ledger.** Credentials hold the result of a check, never the papers behind it.

## Who sees a settlement

| Party | Bonds | Cash | Receipt |
| --- | :-: | :-: | :-: |
| Seller, buyer, agent, verifier, regulator | ✅ | ✅ | ✅ |
| Issuer, custodian | ✅ | | |
| Bank | | ✅ | |
| Anyone else on the ledger | | | |

The verifier sees both legs because it is named on the instruction. If it should know less, it can be given only the terms to screen.

## Compared with a public blockchain

| | Canton | A public EVM chain |
| --- | --- | --- |
| Privacy | Each party receives only the parts of a transaction it is entitled to | Transactions and balances are visible to everyone unless extra privacy technology is added |
| Atomic settlement | One Daml transaction, across contracts owned by different parties | One transaction, across contracts on the same chain |
| Finality | Final once the synchronizer confirms it | Depends on the chain: from immediate to several minutes |
| Who can act | Set by each contract's signatories and controllers, and enforced by the ledger | Written by hand in each contract, usually by checking the caller |
| Assets elsewhere | Can move between synchronizers that share participants | Needs a bridge or messaging protocol to reach other chains |
| Reach | Smaller network, institutional tools | Large public pool of users, wallets and liquidity |

Canton fits here because settlement needs two things together: both legs in one transaction, and the price hidden from parties who only hold one side of it. A public chain gives the first easily, and the second only with more machinery.
