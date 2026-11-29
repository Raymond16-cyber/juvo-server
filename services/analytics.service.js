import BehaviouralInsight from "../models/behaviouralInsights.js";
import Journal from "../models/Journal.js";
import Trade from "../models/Trades.js";
import TradingAccount from "../models/tradingAccounts.js";
import User from "../models/User.js";
import { currencyService } from "./currency/currency.service.js";
import {
  resolveAccountCurrency,
  resolveReportingCurrency,
  resolveTradeCurrency,
} from "./currency/currency.utils.js";

function percent(part, whole) {
  if (!whole) return 0;
  return Number(((part / whole) * 100).toFixed(1));
}

function round(value, digits = 2) {
  return Number(Number(value || 0).toFixed(digits));
}

function getAccountIdFromTrade(trade, journal) {
  return (
    trade.tradingAccount?._id ||
    trade.tradingAccount ||
    journal.tradingAccount?._id ||
    journal.tradingAccount
  );
}

function isClosedTrade(trade) {
  return trade.status === "Closed" || trade.status === "Breakeven";
}

async function toAnalyticsTrade({ trade, journal, account, targetCurrency }) {
  const nativeProfitLoss = Number(trade.profitLoss || 0);
  const nativeCurrency = resolveTradeCurrency(
    trade,
    account || trade.tradingAccount || journal.tradingAccount,
    targetCurrency,
  );
  const closedAt = trade.closedAt || journal.journalDate || new Date();

  if (!nativeCurrency) {
    return {
      ...trade,
      journalDate: journal.journalDate,
      journalId: journal._id,
      nativeProfitLoss,
      nativeCurrency: null,
      moneyValue: null,
      moneyCurrency: targetCurrency,
      conversionUnavailable: true,
      conversionUnavailableReason: "missing_currency",
    };
  }

  if (nativeProfitLoss === 0) {
    return {
      ...trade,
      journalDate: journal.journalDate,
      journalId: journal._id,
      nativeProfitLoss,
      nativeCurrency,
      moneyValue: 0,
      moneyCurrency: targetCurrency,
      conversionUnavailable: false,
      fx: {
        rate: nativeCurrency === targetCurrency ? 1 : null,
        source: "zero-amount",
        rateAt: new Date(closedAt).toISOString(),
        kind: isClosedTrade(trade) ? "historical" : "current",
      },
    };
  }

  try {
    const converted = isClosedTrade(trade)
      ? await currencyService.convertClosedTrade({
          amount: nativeProfitLoss,
          from: nativeCurrency,
          to: targetCurrency,
          closedAt,
        })
      : await currencyService.convertOpenPosition({
          amount: nativeProfitLoss,
          from: nativeCurrency,
          to: targetCurrency,
        });

    return {
      ...trade,
      journalDate: journal.journalDate,
      journalId: journal._id,
      nativeProfitLoss,
      nativeCurrency,
      moneyValue: converted.amount,
      moneyCurrency: targetCurrency,
      conversionUnavailable: false,
      fx: {
        rate: converted.rate,
        source: converted.source,
        rateAt: converted.rateAt,
        kind: converted.kind,
      },
    };
  } catch (error) {
    return {
      ...trade,
      journalDate: journal.journalDate,
      journalId: journal._id,
      nativeProfitLoss,
      nativeCurrency,
      moneyValue: null,
      moneyCurrency: targetCurrency,
      conversionUnavailable: true,
      conversionUnavailableReason: error.code || "fx_rate_unavailable",
    };
  }
}

async function getAnalyticsService(userId, tradingAccountId, dateRange = {}) {
  const [user, accounts] = await Promise.all([
    User.findById(userId).select("preferences reportingCurrency").lean(),
    TradingAccount.find({
      userId,
      isArchived: false,
    }).lean(),
  ]);

  const reportingCurrency = resolveReportingCurrency(user);
  const selectedAccount = tradingAccountId
    ? accounts.find(
        (account) => String(account._id) === String(tradingAccountId),
      )
    : null;
  if (tradingAccountId && !selectedAccount) {
    throw Object.assign(new Error("Trading account not found."), { status: 404 });
  }
  const scopedAccounts = selectedAccount ? [selectedAccount] : accounts;
  const displayCurrency = selectedAccount
    ? resolveAccountCurrency(selectedAccount, reportingCurrency)
    : reportingCurrency;
  const accountById = new Map(
    accounts.map((account) => [String(account._id), account]),
  );

  const journalQuery = { user: userId };
  if (dateRange.from || dateRange.to) {
    journalQuery.journalDate = {
      ...(dateRange.from ? { $gte: dateRange.from } : {}),
      ...(dateRange.to ? { $lte: dateRange.to } : {}),
    };
  }
  if (selectedAccount) {
    const accountTradeJournalIds = await Trade.find({
      user: userId,
      tradingAccount: selectedAccount._id,
    }).distinct("journal");
    journalQuery.$or = [
      { tradingAccount: selectedAccount._id },
      { _id: { $in: accountTradeJournalIds } },
    ];
  }

  const journals = await Journal.find(journalQuery)
    .select(
      "journalDate status psychology review discipline ai trades tradingAccount createdAt planCompliance",
    )
    .populate(
      "trades",
      "symbol instrument direction status profitLoss profitLossCurrency normalizedProfitLoss plannedRR achievedRR session openedAt closedAt riskPercentage tradingAccount closeReason postTradeReview strategyLabel",
    )
    .populate(
      "tradingAccount",
      "accountName broker currency accountCurrency currentBalance",
    )
    .sort({ journalDate: 1 })
    .lean();

  const journalIds = journals.map((journal) => journal._id);
  const storedInsights = await BehaviouralInsight.find({
    user: userId,
    ...(journalIds.length
      ? { journal: { $in: journalIds } }
      : { _id: { $exists: false } }),
  })
    .sort({ createdAt: -1 })
    .limit(8)
    .lean();

  const tradeRows = journals.flatMap((journal) =>
    (journal.trades || [])
      .filter(
        (trade) =>
          !selectedAccount ||
          String(getAccountIdFromTrade(trade, journal)) ===
            String(selectedAccount._id),
      )
      .map((trade) => {
        const account =
          accountById.get(String(getAccountIdFromTrade(trade, journal))) ||
          journal.tradingAccount;
        return { trade, journal, account };
      }),
  );

  const trades = await Promise.all(
    tradeRows.map((row) =>
      toAnalyticsTrade({
        ...row,
        targetCurrency: displayCurrency,
      }),
    ),
  );

  const closedTrades = trades.filter(isClosedTrade);
  const wins = closedTrades.filter((trade) => trade.nativeProfitLoss > 0);
  const losses = closedTrades.filter((trade) => trade.nativeProfitLoss < 0);
  const monetaryTrades = trades.filter((trade) =>
    Number.isFinite(trade.moneyValue),
  );
  const monetaryClosedTrades = closedTrades.filter((trade) =>
    Number.isFinite(trade.moneyValue),
  );
  const conversionUnavailableCount = trades.filter(
    (trade) => trade.conversionUnavailable,
  ).length;
  const netPnl = monetaryClosedTrades.reduce(
    (total, trade) => total + Number(trade.moneyValue || 0),
    0,
  );
  const grossProfit = monetaryClosedTrades.reduce(
    (total, trade) => total + Math.max(0, Number(trade.moneyValue || 0)),
    0,
  );
  const grossLoss = monetaryClosedTrades.reduce(
    (total, trade) => total + Math.min(0, Number(trade.moneyValue || 0)),
    0,
  );
  const profitFactor = grossLoss ? grossProfit / Math.abs(grossLoss) : 0;
  const rrValues = closedTrades.map((trade) => trade.achievedRR ?? trade.plannedRR).filter((value) => typeof value === "number" && Number.isFinite(value));
  const riskValues = trades.map((trade) => trade.riskPercentage).filter((value) => typeof value === "number" && Number.isFinite(value));
  const avgRr = rrValues.length ? rrValues.reduce((total, value) => total + value, 0) / rrValues.length : 0;
  const avgRisk = riskValues.length ? riskValues.reduce((total, value) => total + value, 0) / riskValues.length : 0;

  const bySymbol = {};
  const bySession = {};
  const byDirection = {
    long: { trades: 0, closedTrades: 0, pnl: 0, wins: 0, losses: 0 },
    short: { trades: 0, closedTrades: 0, pnl: 0, wins: 0, losses: 0 },
  };

  trades.forEach((trade) => {
    const symbol = trade.symbol || "UNKNOWN";
    const session = trade.session || "Unspecified";
    const closed = isClosedTrade(trade);
    const pnl = closed && Number.isFinite(trade.moneyValue) ? trade.moneyValue : 0;
    bySymbol[symbol] ??= { symbol, trades: 0, closedTrades: 0, pnl: 0, wins: 0 };
    bySymbol[symbol].trades += 1;
    bySymbol[symbol].pnl += pnl;
    if (closed) bySymbol[symbol].closedTrades += 1;
    if (closed && trade.nativeProfitLoss > 0) bySymbol[symbol].wins += 1;

    bySession[session] ??= { session, trades: 0, closedTrades: 0, pnl: 0, wins: 0 };
    bySession[session].trades += 1;
    bySession[session].pnl += pnl;
    if (closed) bySession[session].closedTrades += 1;
    if (closed && trade.nativeProfitLoss > 0) bySession[session].wins += 1;

    const direction = trade.direction === "short" ? "short" : "long";
    byDirection[direction].trades += 1;
    byDirection[direction].pnl += pnl;
    if (isClosedTrade(trade)) {
      byDirection[direction].closedTrades += 1;
      if (trade.nativeProfitLoss > 0) byDirection[direction].wins += 1;
      if (trade.nativeProfitLoss < 0) byDirection[direction].losses += 1;
    }
  });

  let running = selectedAccount ? Number(selectedAccount.initialBalance || 0) : 0;
  let peakEquity = running;
  let maxDrawdown = 0;
  const equityCurve = journals.map((journal) => {
    const journalTrades = trades.filter(
      (trade) => String(trade.journalId) === String(journal._id),
    );
    const dayPnl = journalTrades.reduce(
      (total, trade) =>
        total + (isClosedTrade(trade) && Number.isFinite(trade.moneyValue) ? trade.moneyValue : 0),
      0,
    );
    running += dayPnl;
    peakEquity = Math.max(peakEquity, running);
    maxDrawdown = Math.max(maxDrawdown, peakEquity - running);
    return {
      date: journal.journalDate,
      label: new Intl.DateTimeFormat("en", {
        month: "short",
        day: "numeric",
      }).format(new Date(journal.journalDate)),
      pnl: round(dayPnl),
      equity: round(running),
      trades: journalTrades.length,
    };
  });
  const recoveryFactor = maxDrawdown ? netPnl / maxDrawdown : 0;

  const disciplineScores = journals
    .map((journal) => journal.discipline?.score)
    .filter((score) => Number.isFinite(score));
  const avgDiscipline = disciplineScores.length
    ? disciplineScores.reduce((total, score) => total + score, 0) /
      disciplineScores.length
    : 0;

  const revengeDays = journals.filter(
    (journal) => journal.discipline?.revengeTraded,
  ).length;
  const overtradeDays = journals.filter(
    (journal) => journal.discipline?.overTraded,
  ).length;
  const planDays = journals.filter(
    (journal) => journal.discipline?.followedTradingPlan,
  ).length;

  const computedInsights = [
    {
      title: "Plan adherence",
      body: journals.length
        ? `You marked the plan as followed on ${planDays} of ${journals.length} journaled days.`
        : "Start journaling to measure how often you follow the plan.",
      score: percent(planDays, journals.length || 1),
      category: "discipline",
    },
    {
      title: "Revenge trading pressure",
      body: revengeDays
        ? `${revengeDays} session${revengeDays === 1 ? "" : "s"} included revenge trading. Size and stop after the first emotional impulse.`
        : "No revenge-trading flags in completed journals. Keep the cool-down rule.",
      score: Math.max(0, 100 - percent(revengeDays, journals.length || 1)),
      category: "psychology",
    },
    {
      title: "Session quality",
      body: Object.values(bySession).sort((a, b) => b.pnl - a.pnl)[0]?.session
        ? `${Object.values(bySession).sort((a, b) => b.pnl - a.pnl)[0].session} is your strongest session by net P/L.`
        : "Log session tags on trades so Juvo can rank your windows.",
      score: Math.round(
        avgDiscipline || percent(wins.length, closedTrades.length || 1),
      ),
      category: "session",
    },
  ];

  const insights = storedInsights.length
    ? storedInsights.map((insight) => ({
        _id: insight._id,
        title: insight.title,
        body: insight.body,
        score: insight.score ?? 0,
        category: insight.category,
        source: insight.source,
        createdAt: insight.createdAt,
      }))
    : computedInsights;

  const bestSession =
    Object.values(bySession).sort((a, b) => b.pnl - a.pnl)[0] || null;
  const worstSession =
    Object.values(bySession).sort((a, b) => a.pnl - b.pnl)[0] || null;
  const activeCurrencies = Array.from(
    new Set(
      scopedAccounts.map((account) => resolveAccountCurrency(account, "USD")),
    ),
  );
  const startingBalance = selectedAccount
    ? Number(selectedAccount.initialBalance || 0)
    : 0;

  const evaluatedJournals = journals.filter(
    (journal) =>
      journal.planCompliance &&
      Array.isArray(journal.planCompliance.checks) &&
      journal.planCompliance.checks.length,
  );
  const ruleViolationMap = new Map();
  let followedTradeCount = 0;
  let violatedTradeCount = 0;
  let followedPnl = 0;
  let violatedPnl = 0;
  let followedWins = 0;
  let violatedWins = 0;
  let followedRrTotal = 0;
  let followedRrCount = 0;
  let violatedRrTotal = 0;
  let violatedRrCount = 0;

  for (const journal of evaluatedJournals) {
    const score = Number(journal.planCompliance?.score);
    const journalTrades = (journal.trades || []).filter(isClosedTrade);
    const journalPnl = journalTrades.reduce(
      (sum, trade) => sum + Number(trade.moneyValue ?? trade.profitLoss ?? 0),
      0,
    );
    const journalWins = journalTrades.filter(
      (trade) => Number(trade.moneyValue ?? trade.profitLoss ?? 0) > 0,
    ).length;
    const rrValues = journalTrades
      .map((trade) => Number(trade.achievedRR))
      .filter((value) => Number.isFinite(value));

    const mostlyFollowed =
      Number.isFinite(score) ? score >= 70 : journal.planCompliance?.counts?.violated === 0;
    if (mostlyFollowed) {
      followedTradeCount += journalTrades.length;
      followedPnl += journalPnl;
      followedWins += journalWins;
      followedRrTotal += rrValues.reduce((sum, value) => sum + value, 0);
      followedRrCount += rrValues.length;
    } else {
      violatedTradeCount += journalTrades.length;
      violatedPnl += journalPnl;
      violatedWins += journalWins;
      violatedRrTotal += rrValues.reduce((sum, value) => sum + value, 0);
      violatedRrCount += rrValues.length;
    }

    for (const check of journal.planCompliance.checks || []) {
      if (check.status !== "violated") continue;
      const key = check.title || check.label || "Rule";
      const current = ruleViolationMap.get(key) || { rule: key, count: 0 };
      current.count += 1;
      ruleViolationMap.set(key, current);
    }
  }

  const avgScoreValues = evaluatedJournals
    .map((journal) => Number(journal.planCompliance?.score))
    .filter((value) => Number.isFinite(value));
  const planComplianceAnalytics = {
    evaluatedJournals: evaluatedJournals.length,
    averageScore: avgScoreValues.length
      ? round(
          avgScoreValues.reduce((sum, value) => sum + value, 0) /
            avgScoreValues.length,
          1,
        )
      : null,
    mostViolatedRules: [...ruleViolationMap.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 5),
    followedVsViolated: {
      followed: {
        journals: evaluatedJournals.filter((journal) => {
          const score = Number(journal.planCompliance?.score);
          return Number.isFinite(score)
            ? score >= 70
            : journal.planCompliance?.counts?.violated === 0;
        }).length,
        trades: followedTradeCount,
        winRate: percent(followedWins, followedTradeCount),
        avgRr: followedRrCount ? round(followedRrTotal / followedRrCount) : null,
        avgPnl: followedTradeCount ? round(followedPnl / followedTradeCount) : null,
      },
      violated: {
        journals: evaluatedJournals.filter((journal) => {
          const score = Number(journal.planCompliance?.score);
          return Number.isFinite(score)
            ? score < 70
            : (journal.planCompliance?.counts?.violated || 0) > 0;
        }).length,
        trades: violatedTradeCount,
        winRate: percent(violatedWins, violatedTradeCount),
        avgRr: violatedRrCount ? round(violatedRrTotal / violatedRrCount) : null,
        avgPnl: violatedTradeCount ? round(violatedPnl / violatedTradeCount) : null,
      },
    },
    note:
      "Comparisons describe association in this period. They do not prove that following the plan caused better results.",
  };

  const emotionCounts = new Map();
  const closeReasonCounts = new Map();
  for (const trade of trades) {
    const review = trade.postTradeReview || {};
    for (const emotion of [
      ...(review.emotionsBefore || []),
      ...(review.emotionsDuring || []),
      ...(review.emotionsAfter || []),
    ]) {
      const key = String(emotion || "").trim();
      if (!key) continue;
      emotionCounts.set(key, (emotionCounts.get(key) || 0) + 1);
    }
    if (trade.closeReason) {
      closeReasonCounts.set(
        trade.closeReason,
        (closeReasonCounts.get(trade.closeReason) || 0) + 1,
      );
    }
  }
  const tradeReviewInsights = {
    reviewedTrades: trades.filter((trade) => trade.postTradeReview?.completedAt)
      .length,
    topEmotions: [...emotionCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([emotion, count]) => ({ emotion, count })),
    topCloseReasons: [...closeReasonCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([reason, count]) => ({ reason, count })),
    note: "Emotion and close-reason tallies come from user reviews. They describe frequency, not causation.",
  };

  return {
    success: true,
    data: {
      currency: displayCurrency,
      reportingCurrency,
      currencyMode: selectedAccount
        ? "single"
        : activeCurrencies.length > 1
          ? "normalized"
          : "single",
      nativeCurrencyMode: activeCurrencies.length > 1 ? "mixed" : "single",
      conversionUnavailable: conversionUnavailableCount > 0,
      conversionUnavailableCount,
      monetaryTradesCount: monetaryTrades.length,
      tradingAccount: selectedAccount
        ? {
            _id: selectedAccount._id,
            accountName: selectedAccount.accountName,
            broker: selectedAccount.broker,
            currency: selectedAccount.currency,
            accountCurrency: resolveAccountCurrency(selectedAccount, "USD"),
            status: selectedAccount.status || "Active",
            isActive: Boolean(selectedAccount.isActive),
          }
        : null,
      summary: {
        journals: journals.length,
        trades: trades.length,
        openTrades: trades.filter((trade) => trade.status === "Open").length,
        closedTrades: closedTrades.length,
        netPnl: round(netPnl),
        winRate: percent(wins.length, closedTrades.length),
        profitFactor: round(profitFactor),
        recoveryFactor: round(recoveryFactor),
        grossProfit: round(grossProfit),
        grossLoss: round(grossLoss),
        maxDrawdown: round(maxDrawdown),
        avgRr: round(avgRr),
        avgRisk: round(avgRisk),
        rrSampleSize: rrValues.length,
        riskSampleSize: riskValues.length,
        avgDiscipline: round(avgDiscipline, 1),
        wins: wins.length,
        losses: losses.length,
        revengeDays,
        overtradeDays,
        bestSession: bestSession
          ? {
              session: bestSession.session,
              trades: bestSession.trades,
              pnl: round(bestSession.pnl),
              winRate: percent(bestSession.wins, bestSession.closedTrades),
            }
          : null,
        worstSession: worstSession
          ? {
              session: worstSession.session,
              trades: worstSession.trades,
              pnl: round(worstSession.pnl),
              winRate: percent(worstSession.wins, worstSession.closedTrades),
            }
          : null,
      },
      equityCurve,
      bySymbol: Object.values(bySymbol)
        .sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl))
        .slice(0, 8)
        .map((item) => ({
          ...item,
          pnl: round(item.pnl),
          winRate: percent(item.wins, item.closedTrades),
        })),
      bySession: Object.values(bySession).map((item) => ({
        ...item,
        pnl: round(item.pnl),
        winRate: percent(item.wins, item.closedTrades),
      })),
      byDirection: {
        long: {
          ...byDirection.long,
          pnl: round(byDirection.long.pnl),
          winRate: percent(
            byDirection.long.wins,
            byDirection.long.closedTrades,
          ),
        },
        short: {
          ...byDirection.short,
          pnl: round(byDirection.short.pnl),
          winRate: percent(
            byDirection.short.wins,
            byDirection.short.closedTrades,
          ),
        },
      },
      insights,
      planCompliance: planComplianceAnalytics,
      tradeReviews: tradeReviewInsights,
      accounts: accounts.map((account) => ({
        _id: account._id,
        accountName: account.accountName,
        broker: account.broker,
        currency: account.currency,
        accountCurrency: resolveAccountCurrency(account, "USD"),
        currentBalance: account.currentBalance,
        currentEquity: account.currentEquity,
        profitTarget: account.profitTarget,
        maxDrawnDown: account.maxDrawnDown,
        isConnected: account.isConnected,
        isActive: Boolean(account.isActive),
        status: account.status || "Active",
        tradesCount: account.trades?.length || 0,
      })),
      startingBalance: round(startingBalance),
    },
  };
}

export { getAnalyticsService };
