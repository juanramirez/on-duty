// Pricing tier controls the price range offered to users for schedule generation.
// 'free'   → €0 always (internal testing)
// 'low'    → approximately €0.10 – €2
// 'medium' → approximately €1   – €10
// 'high'   → approximately €5   – €50
export const pricingTier = 'medium';

// While the app is in beta nobody pays: the estimated price is still shown, crossed out, with "free during the beta".
export const beta = true;
