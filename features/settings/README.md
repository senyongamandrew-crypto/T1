# features/settings

Business profile, branches, staff & roles, devices, appearance, language and
the demo-data reset. Staff writes are Owner-only once auth lands.

`PlanCard` answers "what may this shop do" (branch limits, legacy plan code);
`SubscriptionCard` answers "what does it owe" — platform tier, status, period
end, arrears, the automated-ebanja-reminder SMS balance, the field agent who
signed the shop up, the last three renewals, and a mobile-money renewal request
that lands as `pending` until the platform confirms the money.
