export default () => ({
  port: parseInt(process.env.PORT ?? '3000', 10),
  database: {
    url: process.env.DATABASE_URL,
  },
  payouts: {
    minimumThreshold: parseFloat(process.env.PAYOUT_MINIMUM_THRESHOLD ?? '10'),
  },
});
