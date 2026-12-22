# 🏦 Novation

Private, atomic settlement for tokenized securities on [Canton](https://www.canton.network).

A seller's bond and a buyer's cash change hands in one transaction, or not at all. Compliance rules are checked inside that same transaction, and each party sees only its own part of the trade: the bond's issuer never sees the price, and the bank never sees what was bought.

![The dashboard, viewed as the regulator: one settled trade with both legs moved, and a table of what each party was shown](docs/dashboard.jpg)

> A proof of concept. The bonds and the cash are simulated, and the contracts have not been audited.

## 🔁 How a trade works

```mermaid
sequenceDiagram
    participant S as Seller
    participant B as Buyer
    participant V as Verifier
    participant A as Agent
    S->>S: Sets the bonds aside
    S->>B: Offers them (TradeProposal)
    B->>B: Sets the cash aside
    B->>A: Accepts (SettlementInstruction)
    V->>A: Signs off the trade (ComplianceAttestation)
    A->>A: Settles: bonds to the buyer, cash to the seller, receipt
    Note over S,A: The last step is one transaction. If any check fails, nothing moves.
```

The agent can settle or cancel a trade, but can't change its terms: the seller and buyer have both signed them.

## 📜 Contracts

| Module | What it does |
| --- | --- |
| [Compliance](contracts/daml/Novation/Compliance.daml) | Investor credentials, the issuer's eligibility rules, and sign-off for each trade |
| [Holding](contracts/daml/Novation/Holding.daml) | Tokenized assets and simulated cash, with expiring locks, issuance and redemption |
| [Custody](contracts/daml/Novation/Custody.daml) | Lets a custodian set assets aside up to a limit, but never transfer them |
| [Settlement](contracts/daml/Novation/Settlement.daml) | Proposal, matching, delivery versus payment, and the receipt |

## 🚀 Run it

You need Java 17 or later, Node.js 22 or later, and version 3.7.7 of the Canton SDK (`dpm`):

```sh
curl -sSL https://get.digitalasset.com/install/install.sh | sh -s 3.7.7
```

Build the contracts and start a local ledger. Leave it running:

```sh
cd contracts
dpm build
dpm sandbox --json-api-port 7575 --dar .daml/dist/novation-0.1.0.dar
```

In another terminal, start the dashboard, then open http://localhost:5173 and press **Set up**:

```sh
cd dashboard
npm install
npm run dev
```

To take a trade all the way through, switch party on the left: **Seller** offers, **Buyer** accepts, **Verifier** approves, **Agent** settles. Then open **Bank**, **Issuer** and **Outsider** to see how little each was shown.

## ✅ Tests

```sh
cd contracts && dpm build && cd ../tests && dpm build && dpm test   # contract tests
cd dashboard && npm test                                            # amounts and reconciliation
cd dashboard && npm run test:ledger                                 # the full workflow, on the running ledger
```

The contract tests cover a trade from issuance to redemption and the ways it should be refused: expired or revoked credentials, the wrong verifier, late settlement, mismatched terms, spent or expired locks, and parties acting for someone else. The ledger tests also check exactly which contracts each of the nine parties is shown.

## ⚠️ Limits

- The dashboard acts for every party so one person can demo the whole flow. In real use each firm would run its own, with sign-in, against its own participant node.
- The sandbox has no authentication and forgets everything when it stops.
- After an offer is withdrawn or rejected, the bonds stay locked until the lock runs out, one minute after the trade's deadline. Then the seller can release them.
- Holdings can be split but not merged, so a trade needs one holding large enough to cover it.
- Setting assets aside through a custodian is covered by the contracts and their tests, but not by the dashboard yet.

More on the design in [docs/architecture.md](docs/architecture.md).
