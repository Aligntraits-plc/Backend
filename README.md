# AlignTraits backend, 23 December 2026: launch fixes and Finance

Deploy this first, then the website zip.

This zip also holds everything from aligntraits-backend-launch-2026-12-23.zip. If you have not deployed that one, skip it and use this one.

## How to use it
1. Copy the src folder over your backend folder and replace the files.
2. Push to GitHub as usual. Railway deploys it.

No new Railway settings. PAYSTACK_SECRET_KEY must be the live key, as it is today. The new tables are created when the server starts.

## What changed since the launch zip
- Finance, for super admins only: payments, fees, refunds, money out, monthly statements and CSV downloads.
- It reads Paystack when the page opens and every night. It cannot charge, refund or send money.
- The first time you open Finance it reads up to 3 years of payments. That can take a minute or two.
- Refunds made in Paystack show by themselves. A refunded payment no longer counts for a referral partner.
- The old address that listed every student payment is now for super admins only.
- No one can start a monthly plan any more, not even from an old page.
- A short database problem no longer signs people out.
- Finance has its own entries in Team activity.

## Check after deploying
1. Sign in as a super admin and open Finance once the website zip is live too.
2. Compare last month's Money in with Paystack.
