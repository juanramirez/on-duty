// A search has stagnated when, in the last `generations` generations, the best score has not improved by `epsilon` over the best it
// had before. The best of each window is used (not the last value) because the best score of a generation can dip a little.
export const hasStagnated = ({history, generations, epsilon}) => {
    if (!(generations > 0) || history.length <= generations) return false;

    const before = Math.max(...history.slice(0, -generations));
    const recent = Math.max(...history.slice(-generations));

    return recent - before < epsilon;
};

// Stopping early is only fair when nothing is still being repaired: while a hard constraint is broken, the search goes on.
// `hardConstraintsMet` is a function because checking it costs one evaluation and is only needed once the score has stagnated.
export const shouldStopForStagnation = ({history, generations, epsilon, hardConstraintsMet}) =>
    hasStagnated({history, generations, epsilon}) && hardConstraintsMet();
