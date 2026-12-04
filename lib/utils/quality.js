// The score is dominated by the hard constraints (they own 99 of its ~99.03 points), so by itself it hides whether the schedule is
// good. Once every hard constraint is met they contribute exactly their weights, and what is left is the quality of the distribution:
// how much of the soft criteria's weight the schedule earned (0..1). It is null while a hard constraint is broken (the number would
// mean nothing) or when there is no soft criterion to earn.
export const qualityOf = ({score, hardConstraintsMet, weights, hardKeys}) => {
    if (!hardConstraintsMet || !Number.isFinite(score)) return null;

    const sum = (keys) => keys.reduce((total, key) => total + (weights[key] ?? 0), 0);
    const hardWeight = sum(hardKeys);
    const softWeight = sum(Object.keys(weights).filter(key => !hardKeys.includes(key)));

    if (!(softWeight > 0)) return null;

    return Math.min(1, Math.max(0, (score - hardWeight) / softWeight));
};
