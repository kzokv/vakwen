# Vakwen Domain Language

Domain terms for portfolio accounting and Vakwen releases.

## Capital Reduction

**Capital Reduction Announcement**:
The published terms and schedule of a security's capital reduction, reusable across affected holdings. It does not establish any particular account's delivered shares, deductions, or cash receipts.
_Avoid_: Posted account adjustment, settlement receipt

**Account Capital Reduction**:
The application of a capital reduction to one brokerage account's eligible holding, with its own confirmed quantities, receipts, fees, and reconciliation status.
_Avoid_: Company-wide posting, automatic adjustment of every holding

**Capital Reduction History**:
A portfolio's record of registered capital reductions for a security it still held immediately before conversion. It includes the total shares held at that point and the old shares' last unadjusted closing price and trading date.
_Avoid_: Market-wide capital reduction history

**Capital Reduction Amendment**:
An explicitly confirmed correction to a posted account capital reduction that preserves the prior version, the reason for correction, and who made it.
_Avoid_: Silent overwrite, replacement trade

**Capital Reduction Trading Suspension**:
The announced period during which a security cannot be traded because of its capital reduction. The suspension period is distinct from the share-conversion effective time and cash-receipt date.
_Avoid_: Market closure, conversion date

**Capital Repayment**:
The gross amount returned to a shareholder through a cash capital reduction, before deductions and separate fractional-share settlement.
_Avoid_: Dividend, net cash receipt

**Capital Repayment Receivable**:
The gross repayment entitlement recognized at share conversion that has not yet been settled. It contributes to portfolio value separately from bank cash and fractional-share entitlement.
_Avoid_: Cash balance, dividend income

**Capital Reduction Cash Receipt**:
The actual cash credited to a shareholder for a capital reduction; its breakdown may remain unresolved even when the credited amount is known.
_Avoid_: Gross repayment, verified cost reduction

**Capital Reduction Reconciliation**:
The determination of how confirmed share delivery and cash receipts correspond to capital repayment, fractional-share settlement, deductions, and unexplained differences. A posted capital reduction can remain unreconciled.
_Avoid_: Posting confirmation, automatic fee attribution

**Pending Fractional-Share Entitlement**:
The fractional entitlement remaining after a share conversion whose settlement is not yet confirmed. It is separate from delivered tradable shares and does not establish that cash has been received.
_Avoid_: Tradable fractional share, received cash in lieu

**Fractional-Share Fee Offset**:
The application of fractional-share settlement proceeds against a processing fee instead of depositing those proceeds as cash. The proceeds, fee, and amount offset remain distinct amounts.
_Avoid_: Missing cash, capital repayment deduction

## Transaction Drafts

**Posted Draft Row**:
A confirmed draft row whose trade and accounting effects have been recorded together. A posted row remains posted while historical portfolio snapshots are refreshed and notifications are delivered.
_Avoid_: Pending trade, completed snapshot refresh

## Product Releases

**Vakwen Release**:
A single product version shared by the web app, API, MCP tools, shared libraries, and database migrations. Each distinct revision receives its version on its first successful production deployment and keeps it on redeployment.
_Avoid_: Component version, deployment attempt, feature milestone

**Vakwen Breaking Change**:
A change that breaks an existing public API, MCP tool contract, supported data format, or agreed accounting or financial rule. A correction that restores an agreed rule remains a bug fix even when historical results change.
_Avoid_: Any change to calculated results

**Vakwen Release Manifest**:
The authoritative record of an approved Vakwen version, its exact revision, release notes, and associated tickets. It remains available even while publication is pending.
_Avoid_: Published release notes

**Vakwen Release Ticket**:
The single tracking issue for one Vakwen release, including a hotfix. It links the work included in that release and tracks scope, approval, deployment, and publication.
_Avoid_: Feature ticket, bug ticket, release manifest
