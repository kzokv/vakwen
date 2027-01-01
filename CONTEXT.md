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

## Purchases

**Purchase Method**:
Whether a purchase was placed as a one-time order or executed under a recurring investment arrangement. The method is unknown when neither is established and is independent of how the purchase was funded.
_Avoid_: Funding source, payment method

**Reward Points**:
Loyalty points earned outside the portfolio and redeemed directly toward a securities purchase. The issuer can be a bank, broker, card issuer, or another rewards provider.
_Avoid_: Credit-card points as a catch-all, vouchers, cashback credits

**Reward Program**:
The loyalty program whose points were redeemed for a purchase. Its name can be unknown even when the redemption is confirmed.
_Avoid_: Issuer name, brokerage account

**Non-cash Contribution**:
Value supplied from outside the portfolio without a cash deposit. Reward points redeemed toward a purchase contribute their monetary value as invested capital on the trade date.
_Avoid_: Investment income, trading profit

**Points Contributions**:
The total monetary value of reward points applied to purchases during a period, grouped by settlement currency and attributed to each purchase's trade date. Selling the securities leaves the historical contribution intact.
_Avoid_: Points balance, current holdings cost, investment income

**Unknown program**:
The Points Contributions category for a redemption whose monetary value is known but whose reward program is unidentified.
_Avoid_: Unallocated, unknown redemption value

**Unallocated**:
The Points Contributions category for a confirmed total shared by multiple known reward programs when the amount attributable to each is unavailable.
_Avoid_: Unknown program, unreconciled funding

**Points Redemption**:
One use of reward points toward a purchase. A purchase can include multiple redemptions, each with its own monetary value and, when known, program name and points count.
_Avoid_: Entire purchase, cash payment

**Aggregate Redemption**:
The confirmed combined monetary value of several points redemptions on one purchase when their individual values are unavailable. It counts once toward the purchase's funding and leaves the allocation between programs unknown.
_Avoid_: Estimated allocation, additional redemption

**Points Redemption Value**:
The amount covered by an individual or aggregate redemption in the trade's settlement currency. The sum of these values determines the purchase's non-cash contribution.
_Avoid_: Points count, nominal points value

**Effective Redemption Rate**:
The monetary value of one redemption divided by its points count, expressed in currency per point. The rate is unknown when the points count is unavailable.
_Avoid_: Fixed program rate

**Gross Trade Value**:
The value of the securities traded before commission, taxes, or any allocation between cash and points. The broker's reported gross value can differ from quantity times unit price because of rounding.
_Avoid_: Cash settlement, acquisition cost

**Acquisition Cost**:
The total cost of acquiring a holding, including the portion paid with redeemed points. A purchase funded entirely with points retains its full acquisition cost.
_Avoid_: Out-of-pocket cost, cash settlement

**Cash Settlement**:
The amount of cash debited from or credited to the brokerage account for a trade. A purchase funded entirely with points has zero cash settlement.
_Avoid_: Acquisition cost, total trade value

**Settlement Date**:
The date the broker reports that a trade settled, including a purchase with zero cash settlement. It can differ from the trade date on which the holding and points contribution are recognized.
_Avoid_: Trade date, contribution date

**Purchase Funding**:
The classification of a purchase as cash only, points only, or split payment, determined by which amounts contribute to its acquisition cost.
_Avoid_: Purchase method, order type

**Split Payment**:
A purchase funded by both cash and redeemed points. Paying only the commission in cash while points cover the securities still counts as a split payment.
_Avoid_: Partial fill, installment purchase

**Points Funding Evidence**:
An explicit broker statement or user instruction identifying redeemed points as payment for a specific purchase. It establishes that points were used, while the payment amounts determine whether cash was also used.
_Avoid_: Zero cash settlement alone, recurring purchase status

**Derived Funding Amount**:
The single missing cash or redemption amount determined from the acquisition cost and all other known payments when the funding method is confirmed. An explicit zero is a known amount.
_Avoid_: Estimated payment, broker-reported amount

**Purchase Funding Reconciliation**:
The comparison of a purchase's acquisition cost with the sum of cash paid and all points redemption values. Funding reconciles only when those amounts balance exactly.
_Avoid_: Broker rounding check, approximate match

**Purchase Funding Amendment**:
An explicitly confirmed correction to the funding of a posted purchase. It preserves the original purchase, the previous and corrected funding details, and the reason for the change.
_Avoid_: Replacement purchase, cash deposit

## Transaction Drafts

**Transaction Note**:
Human-readable context attached to an individual transaction and retained when it is posted. A note alone does not establish how a purchase was funded.
_Avoid_: Source evidence, batch note, amendment reason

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
