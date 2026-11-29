// What a calculation costs, in credits (1 credit = 1 euro, decided 2026-11-27; see docs/fase-2-creditos.es.md).
//
//   workRatio = (population × islands × generation limit / reference work) × (days × doctors × active criteria / reference environment)
//   price     = BASE_PRICE × workRatio ^ EXPONENT × tier multiplier          (sublinear: doubling the work raises it ~32%)
//
// The price is the MAXIMUM of a calculation: it is reserved when it starts and, when it ends, only what was calculated is charged
// (chargeFor). This is the only copy of the formula; the page asks the server for it (GET /api/quote).
export const PRICE_CONFIG = {
    BASE_PRICE: 3.00,                    // price at the reference values, medium tier
    EXPONENT: 0.40,
    REF_ALGO_WORK: 1000 * 3 * 500,       // 1,500,000 evaluations
    REF_ENV: 30 * 10 * 12,               // 30 days × 10 doctors × 12 criteria
    MIN_CHARGE: 1,                       // a calculation with a result costs at least 1 credit
    TIERS: {
        free: {multiplier: 0},
        low: {multiplier: 0.15},
        medium: {multiplier: 1.00},
        high: {multiplier: 5.00}
    }
};

export const round2 = (value) => Math.round(value * 100) / 100;

export const daysInMonth = (month) => {
    const [year, monthIndex] = month.split('-').map(Number);
    return new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();
};

export const algorithmWork = (algorithm) =>
    algorithm.populationSize * (algorithm.islandOptions?.islands || 1) * algorithm.generationLimit;

// The most a calculation can cost. 0 for the free tier; otherwise never below the minimum charge.
export const priceFor = ({config, month, tier = 'medium'}) => {
    const {multiplier} = PRICE_CONFIG.TIERS[tier] ?? PRICE_CONFIG.TIERS.free;
    if (multiplier === 0) return 0;

    const activeCriteria = Object.values(config.algorithm.evaluatorWeights || {}).filter(weight => weight > 0).length;
    const environment = daysInMonth(month) * config.doctors.length * Math.max(1, activeCriteria);
    const workRatio = (algorithmWork(config.algorithm) / PRICE_CONFIG.REF_ALGO_WORK) * (environment / PRICE_CONFIG.REF_ENV);
    const raw = PRICE_CONFIG.BASE_PRICE * Math.pow(workRatio, PRICE_CONFIG.EXPONENT) * multiplier;

    return round2(Math.max(PRICE_CONFIG.MIN_CHARGE, raw));
};

// You pay what was calculated: the price in proportion to the generations done over the limit, with a minimum of 1 credit
// (and never more than the reserve). `generations` null/undefined means there was no result at all: nothing is charged.
export const chargeFor = ({price, generations, generationLimit}) => {
    if (price === 0 || generations == null) return 0;
    const done = Math.min(1, Math.max(0, generations) / generationLimit);
    return round2(Math.min(price, Math.max(PRICE_CONFIG.MIN_CHARGE, price * done)));
};
