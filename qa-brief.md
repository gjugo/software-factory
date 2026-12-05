- Money: a price the consumer sees equals what Stripe charges, to the cent. Amounts are stored NET and charged GROSS
  through ConsumerPriceCalculator / VatCalculator (rates 0, 5, 13, 25 %); the platform fee is frozen per order. Any
  change that touches prices, fees, VAT or payouts gets a worked example in your report.
- Fiscalization: a sale produces two SOLO receipts (service and platform fee). The stub must be on (soloMode STUB on
  /q/health/ready) before anything fiscalizes.
- Storefront: every user-facing string exists in all three locales (collie-ui/messages hr.json, en.json, de.json) and
  the pages read well in Croatian; localized routes still resolve; the dashboard pages need a signed-in user; layout
  holds at 390×844 and at desktop width; no errors in the browser console.
- Admin: /admin/v2 refuses consumers and providers; admin pages work for the admin account.
- API: right status codes, validation errors for bad input, no stack traces in responses; collie-api's unit AND
  integration tests pass.
- Roles: check a change as each role it affects (consumer, provider, admin), and as the other consumer or provider
  where data belongs to someone.
