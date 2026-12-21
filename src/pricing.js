const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function computeElapsedSec(session, nowMs = Date.now()) {
  if (!session.started_at) return 0;
  const startMs = new Date(session.started_at).getTime();
  const pausedTotal = Number(session.accumulated_paused_sec || 0);
  if (session.status === "Paused" && session.paused_at) {
    const pauseMs = new Date(session.paused_at).getTime();
    return Math.max(0, Math.floor((pauseMs - startMs) / 1000) - pausedTotal);
  }
  if (session.ended_at) {
    const endMs = new Date(session.ended_at).getTime();
    return Math.max(0, Math.floor((endMs - startMs) / 1000) - pausedTotal);
  }
  return Math.max(0, Math.floor((nowMs - startMs) / 1000) - pausedTotal);
}

export function computeGamingBreakdown(
  gameType,
  elapsedSec,
  players = 1,
  startedAt = new Date(),
) {
  const dayName = DAYS[new Date(startedAt).getDay()];
  const dp = gameType?.day_pricing_json || {};
  const pIdx = Math.max(0, Number(players) - 1);
  const intervalMin = Math.max(1, Number(gameType?.billing_interval_min || 60));
  const graceMin = Math.max(0, Number(gameType?.grace_period_min || 0));

  // Bonus time subtraction
  let effectiveSec = elapsedSec;
  const bt = gameType?.bonus_time_json;
  if (bt && bt.enabled && Array.isArray(bt.tiers?.[dayName])) {
    const elapsedMin = elapsedSec / 60;
    let bestBonus = 0;
    for (const tier of bt.tiers[dayName]) {
      if (elapsedMin >= Number(tier.played_min || 0)) {
        bestBonus = Math.max(bestBonus, Number(tier.bonus_min || 0));
      }
    }
    effectiveSec = Math.max(0, effectiveSec - bestBonus * 60);
  }

  let effectiveMin = effectiveSec / 60;
  if (graceMin > 0 && effectiveMin > intervalMin) {
    const remainder = effectiveMin % intervalMin;
    if (remainder > 0 && remainder <= graceMin) {
      effectiveMin -= remainder;
    }
  }

  // Happy hours check
  const hh = gameType?.happy_hours_json;
  let useHappyHour = false;
  if (hh && hh.enabled && Array.isArray(hh.days) && hh.days.includes(dayName)) {
    const d = new Date(startedAt);
    const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    if (hh.from && hh.to && hhmm >= hh.from && hhmm <= hh.to) {
      useHappyHour = true;
    }
  }

  const fixedTable = useHappyHour && hh.fixed ? hh.fixed : dp.fixed;
  const hourlyRate = Number(
    fixedTable?.[dayName]?.[pIdx] ??
      fixedTable?.[dayName]?.[0] ??
      gameType?.base_rate_per_hr ??
      80,
  );

  // Custom milestone pricing
  if (
    gameType?.pricing_mode === "custom" &&
    Array.isArray(dp.levels) &&
    dp.custom
  ) {
    const playerCustom = dp.custom[pIdx]?.[dayName] || dp.custom[0]?.[dayName];
    if (Array.isArray(playerCustom) && dp.levels.length) {
      for (let i = 0; i < dp.levels.length; i++) {
        if (effectiveMin <= Number(dp.levels[i])) {
          return {
            cost: Number(Number(playerCustom[i] ?? hourlyRate).toFixed(2)),
            units: 1,
            intervalMin: Number(dp.levels[i]),
            unitRate: Number(playerCustom[i] ?? hourlyRate),
            hourlyRate,
          };
        }
      }
      const maxLvl = Number(dp.levels[dp.levels.length - 1]);
      const maxPrice = Number(playerCustom[dp.levels.length - 1] ?? hourlyRate);
      const extraUnits = Math.ceil(
        Math.max(0, effectiveMin - maxLvl) / intervalMin,
      );
      const unitRate = Number(hourlyRate.toFixed(2));
      return {
        cost: Number((maxPrice + extraUnits * unitRate).toFixed(2)),
        units: 1 + extraUnits,
        intervalMin,
        unitRate,
        hourlyRate,
      };
    }
  }

  // Fixed interval ceiling billing (rate card value is the price per billing_interval_min)
  const units = Math.max(1, Math.ceil(effectiveMin / intervalMin));
  const unitRate = Number(hourlyRate.toFixed(2));
  const cost = Number((units * unitRate).toFixed(2));
  return { cost, units, intervalMin, unitRate, hourlyRate };
}

export function computeGamingCost(
  gameType,
  elapsedSec,
  players = 1,
  startedAt = new Date(),
) {
  return computeGamingBreakdown(gameType, elapsedSec, players, startedAt).cost;
}

export function computeAccessoriesCost(accessoriesUsed = [], elapsedSec = 0) {
  const hours = Math.max(1, Math.ceil(elapsedSec / 3600));
  return Number(
    accessoriesUsed
      .reduce((sum, a) => {
        const qty = Number(a.qty || 1);
        const price = Number(a.price || 0);
        return (
          sum + (a.billing === "time_based" ? price * hours * qty : price * qty)
        );
      }, 0)
      .toFixed(2),
  );
}

export function computeSnacksCost(snacksUsed = []) {
  return Number(
    snacksUsed
      .reduce(
        (sum, s) => sum + Number(s.sale_price || 0) * Number(s.qty || 1),
        0,
      )
      .toFixed(2),
  );
}

// Proportional discount distribution & GST split (matching GameBiller gstSplit)
export function computeGstSplit({
  play = 0,
  accessories = 0,
  food = 0,
  discountAmount = 0,
  discountOn = { play: true, accessories: false, food: false },
  gstEnabled = false,
  gamingTaxPct = 18,
  foodTaxPct = 5,
}) {
  const buckets = {
    play: Math.max(0, Number(play || 0)),
    accessories: Math.max(0, Number(accessories || 0)),
    food: Math.max(0, Number(food || 0)),
  };

  const disc = Number(discountAmount || 0);
  if (disc > 0) {
    const keys = ["play", "accessories", "food"].filter(
      (k) => discountOn?.[k] !== false,
    );
    const eligibleSum = keys.reduce((s, k) => s + buckets[k], 0);
    if (eligibleSum > 0) {
      const applied = Math.min(disc, eligibleSum);
      for (const k of keys) {
        buckets[k] = Math.max(
          0,
          buckets[k] - applied * (buckets[k] / eligibleSum),
        );
      }
    }
  }

  const netGaming = Number((buckets.play + buckets.accessories).toFixed(2));
  const netFood = Number(buckets.food.toFixed(2));
  const subtotalAfterDisc = Number((netGaming + netFood).toFixed(2));

  let gamingTax = 0;
  let foodTax = 0;
  if (gstEnabled) {
    gamingTax = Number(
      ((netGaming * Number(gamingTaxPct || 0)) / 100).toFixed(2),
    );
    foodTax = Number(((netFood * Number(foodTaxPct || 0)) / 100).toFixed(2));
  }
  const taxAmount = Number((gamingTax + foodTax).toFixed(2));
  const totalAmount = Number((subtotalAfterDisc + taxAmount).toFixed(2));

  return {
    netGaming,
    netFood,
    subtotalAfterDisc,
    gamingTax,
    foodTax,
    taxAmount,
    totalAmount,
  };
}
