# Redeemed points count as non-cash contributions

Accepted on 2026-12-31.

When an investor redeems externally earned reward points toward a purchase, recognize their monetary value as an external non-cash contribution and include that value once in the holding's acquisition cost. Only the cash actually paid reduces brokerage cash.

Treating the purchase as a zero-cost acquisition would count the reward as investment profit. For example, if points cover a purchase costing NT$1,000 and the holding later reaches NT$1,200, the unrealized gain is NT$200 and the purchase leaves cash unchanged.

## Eligible rewards

The first release accepts reward points from any issuer, including banks, card issuers, and brokers. Eligibility depends on where the points were earned and whether they were redeemed directly toward the purchase. A broker can issue eligible points even when it also executes the trade.

The first release supports multiple redemptions on a single purchase, including redemptions from different programs. Offer one redemption initially when entering points funding and allow the user to add more.

For each redemption, the reward program name and redeemed points quantity are independently optional. Preserve the name as free text without requiring a program registry. Retain whichever details are available for history, filtering, and reporting. A confirmed redemption with a known or validly derived monetary value can be posted even when both details are missing.

Defer vouchers, cashback credits, gift cards, and other non-cash funding sources until their accounting treatment is defined. A payment from one of these sources must not be classified as reward points to reconcile a purchase.

## Markets and currencies

The first release supports points funding for purchases across all markets and instruments supported by Vakwen. The acquisition cost, cash settlement, and every redemption value must share the trade's settlement currency, which matches the brokerage account currency.

If the only reported redemption value is in another currency, request the settlement-currency amount before posting. For example, a TWD redemption value alone cannot establish the USD amount applied to a USD purchase. Vakwen does not convert the reward value using an assumed exchange rate.

## Valuation

Sum the monetary values of all redemptions to determine the purchase's non-cash contribution. Derive each effective rate separately when its points count is known. Combining counts from different programs would mix distinct units. A missing count leaves that rate unknown and does not invalidate a known redemption value.

For example, if 3,000 points cover NT$1,000, multiplying by a rounded rate of NT$0.33 per point would understate the contribution by NT$10. Preserve the NT$1,000 even when the displayed rate is rounded.

## Aggregate redemptions

When the combined monetary value is confirmed but the individual redemption values are unavailable, record one aggregate redemption. Retain known program details as supporting evidence. Leave program allocations and individual rates unknown.

For example, NT$100 cash and a confirmed NT$900 across two programs fully fund a purchase costing NT$1,000. The aggregate contributes NT$900 once. If a later statement shows NT$600 and NT$300, an explicitly confirmed amendment can replace the aggregate with those two redemptions. The contribution, cash balance, and acquisition cost stay unchanged.

## Purchase funding

The first release supports cash-only purchases, points-only purchases, and split payments. Acquisition cost equals cash paid plus the sum of all redemption values. Express cash paid as a positive amount when reconciling the purchase and record its debit in the cash ledger. Multiple redemptions with zero cash paid still constitute a points-only purchase.

Derive the classification from the amounts so a separate label cannot contradict the payment. For a purchase costing NT$1,001 including commission, the following funding choices leave acquisition cost unchanged.

| Purchase funding | Cash paid | Redemption values | Cash balance change | Non-cash contribution |
| --- | ---: | ---: | ---: | ---: |
| Cash only | NT$1,001 | NT$0 | −NT$1,001 | NT$0 |
| Points only | NT$0 | NT$1,001 | NT$0 | NT$1,001 |
| Split payment | NT$1 | NT$1,000 | −NT$1 | NT$1,000 |
| Split payment | NT$101 | NT$600 + NT$300 | −NT$101 | NT$900 |

## Settlement in transaction history

Use the same meanings in the web app, API, and MCP. On purchases, `settlementAmount` is the actual cash paid, `bookedCostAmount` is the full acquisition cost, and `pointsRedemptionAmount` is the sum of monetary redemption values in the settlement currency. Include an aggregate redemption only once.

For a purchase costing NT$1,001 paid entirely with points, report `settlementAmount` as 0, `settlementAvailable` as true, and both `bookedCostAmount` and `pointsRedemptionAmount` as 1,001. Display NT$0 explicitly.

Zero-value ledger entries are permitted for confirmed points-only settlements. A linked zero entry documents settlement without changing cash, producing income, or recording another contribution. Booking and replay must agree. The [implementation plan](../001-architecture/reward-points-purchases.md) describes the proposed storage and migration.

## Broker-reported gross trade value

Use the broker's reported gross trade value for cash-only, points-only, and split purchases. Add commission and applicable taxes once to determine acquisition cost. Keep quantity and unit price unchanged, retain the calculated gross value for comparison, and show any difference during review. When the broker omits the gross value, use the calculated value.

For example, 37 shares at NT$27.05 give a calculated gross value of NT$1,000.85. If the broker reports NT$1,000 gross and NT$1 commission with no tax, acquisition cost is NT$1,001. Recalculating gross from the unit price during historical replay would overstate cost by NT$0.85.

## Exact funding reconciliation

Warn during review when the broker's gross value or commission differs from Vakwen's calculation. Such a difference alone does not block posting. Once acquisition cost is established, block posting for any funding shortfall or excess. Never change supplied cash, points, or fee amounts silently to force a match.

For a purchase costing NT$1,001 with confirmed zero cash settlement, a redemption value of NT$1,000 leaves NT$1 unexplained. A redemption value of NT$1,002 exceeds the cost by NT$1. Both purchases remain unposted until the discrepancy is resolved.

## Missing payment amounts

When the funding method is confirmed and exactly one payment amount is missing, automatically subtract the sum of known payments from the established acquisition cost to derive the missing cash or redemption amount. Treat an explicit zero as known. Distinguish broker-provided, manually supplied, and derived amounts in the posting preview.

For a confirmed points purchase costing NT$1,001, a reported cash settlement of NT$0 implies NT$1,001 in points. If the broker instead reports NT$1,000 in points and omits cash settlement, derive NT$1 cash. If both amounts are supplied, reconcile them without replacing either. If both are missing on a points purchase, the split is unresolved and posting remains blocked.

## Evidence of points funding

Accept explicit broker evidence or a user instruction identifying points as payment for the purchase. An MCP agent may extract that evidence into a draft without a separate funding confirmation. The usual posting review still applies.

Zero cash settlement alone leaves the funding source unresolved. Ask for clarification before attributing any amount to points. A recurring order, prior points purchases, or an agent's inference cannot establish redemption. Keep the existing cash default for ordinary purchases with no indication of alternative funding.

## Purchase method

The first release records purchase method independently of funding. Use one-time for an explicitly identified one-time order, recurring for a purchase made under a recurring investment arrangement, and unknown when evidence is missing, including for historical purchases. Any method can accompany cash only, points only, or a split payment.

Use this classification for history, filtering, and reporting. It has no accounting effect and does not schedule future orders.

## Transaction notes

Preserve each transaction's note through posting for all transaction types, including cash purchases and sales. Show it in web and MCP transaction history. Keep the original source evidence separate and accessible through authorized review. Accounting follows the structured transaction facts. A note alone cannot establish a funding method or change a balance.

## Recognition date

Recognize the non-cash contribution on the trade date alongside the acquired holding. Delaying recognition until settlement would temporarily count the contributed value as investment gain. Retain the actual settlement date separately for history and reconciliation, even when cash settlement is zero. Settlement does not trigger a second contribution.

## Points Contributions reporting

The first release reports Points Contributions separately in the web app and MCP. Sum redemption values by settlement currency, counting each redemption once. Support filters for trade date range, account, ticker, and reward program. Exclude these contributions from investment income and profit.

Use purchase history for the metric so a later sale leaves historical contributions intact. For example, if an investor buys securities with NT$900 in points in January and sells the entire holding in February, January still shows NT$900 in contributions. The sale adds nothing to February's contributions.

### Attribution by reward program

Assign each redemption value to exactly one reporting category. Use **Unknown program** when the program is unidentified. Use **Unallocated** when several known programs share a confirmed total and their individual amounts are unavailable. Include both categories in the overall total. A named program filter includes only amounts attributable to that program, even when the program appears in the supporting evidence for an aggregate redemption.

For the same date range, account, ticker, and settlement currency, all categories together must equal total Points Contributions. This example shows how a confirmed breakdown changes attribution without changing the total.

| Reporting category | Before breakdown | After confirmed amendment |
| --- | ---: | ---: |
| Program A | NT$6,000 | NT$6,600 |
| Program B | NT$2,000 | NT$2,300 |
| Unknown program | NT$1,000 | NT$1,000 |
| Unallocated | NT$900 | NT$0 |
| Total Points Contributions | NT$9,900 | NT$9,900 |

## Fee recomputation

Preserve confirmed cash settlement and redemption amounts during fee recomputation. If a proposed fee change would break exact funding reconciliation, flag the purchase in the preview, leave it unchanged, and let unaffected transactions proceed. Applying the conflicting change requires an explicitly confirmed amendment that reconciles the purchase.

For example, a purchase funded entirely by NT$1,001 in points includes NT$1 commission. Recalculating the commission at NT$3 would leave NT$2 unfunded. Show that shortfall and keep the original commission, zero cash settlement, and NT$1,001 contribution intact.

## Historical corrections

Extend the existing audited amendment workflow to correct purchase funding. Preserve the transaction ID and original draft linkage. Require a reason, a preview of the effects, and explicit confirmation for every historical funding correction. Evidence of points use alone never authorizes an amendment. Deployment leaves posted purchases unchanged.

Record the previous and corrected funding details, then recalculate affected historical balances and performance. Retrying the same confirmed amendment must apply its effects only once. Correcting only the payment method leaves share quantity and acquisition cost unchanged. For example, reclassifying a fully cash-funded NT$1,001 purchase as fully points-funded removes the original cash debit and recognizes a single NT$1,001 non-cash contribution.
