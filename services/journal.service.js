import BehaviouralInsight from "../models/behaviouralInsights.js";
import Journal from "../models/Journal.js";
import Trade from "../models/Trades.js";
import TradingAccount from "../models/tradingAccounts.js";
import TradingPlan from "../models/tradingPlan.js";
import User from "../models/User.js";
import { analyzeJournalWithAi } from "./ai.service.js";
import { currencyService } from "./currency/currency.service.js";
import {
  resolveAccountCurrency,
  resolveReportingCurrency,
  resolveTradeCurrency,
} from "./currency/currency.utils.js";
import { userCanUseJuvoAi } from "./entitlement.service.js";
import { syncAchievementsAfterActivity } from "./achievements/achievement.service.js";
import {
  MIN_NOTE_CHARS,
  getJournalStreakService,
  recordQualifyingJournalActivity,
} from "./journalStreak.service.js";
import {
  getActiveNoTradeLockForDay,
  getTodayNoTradeDayService,
  markNoTradeDaySupersededByTrade,
} from "./noTradeDay.service.js";
import { calculateTradeSetup } from "./tradeCalculation/tradeCalculation.service.js";
import { presentTradeForClient } from "./screenshotReview.service.js";
import {
  applyClosedTradeToAccount,
  attachTradeToActiveAccount,
  isTradingAccountInPlay,
  setActiveTradingAccount,
} from "./tradingAccountService.js";
import {
  validateCloseTradeInput,
  validateCompleteJournalInput,
  validateJournalInput,
  validateTradeInput,
  validateTradeReviewInput,
} from "../validations/journal.validation.js";
import {
  applyJournalBehaviourFlags,
  applyTradeBehaviourFlags,
  runBehaviourDetectionSafe,
} from "./behaviour.service.js";

const JOURNAL_LIST_SELECT =
  "_id journalDate status tradingAccount trades psychology review discipline ai behaviourFlags createdAt updatedAt";

const TRADE_LIST_SELECT =
  "symbol instrument direction status entryPrice exitPrice stopLoss takeProfit lotSize requestedLotSize remainingLotSize riskPercentage profitLoss profitLossCurrency normalizedProfitLoss plannedRR achievedRR session customSessionLabel orderType strategyLabel setup notes openedAt closedAt createdAt tradingAccount source platform brokerMetadata commission swap fee externalId externalPositionId externalOrderId externalDealId screenshotAnalysis behaviourFlags closeReason hitTakeProfit hitStopLoss exitFollowedPlan partialCloses postTradeReview aiTradeAnalysis";

const ACCOUNT_LIST_SELECT =
  "accountName accountNumber broker accountType currency accountCurrency currentBalance currentEquity isActive status profitTarget maxDrawnDown initialBalance";
function populateTrades(query, includeExportFields = false) {
  return query.populate({
    path: "trades",
    select: includeExportFields
      ? `${TRADE_LIST_SELECT} pips screenshots`
      : TRADE_LIST_SELECT,
    populate: {
      path: "tradingAccount",
      select: "accountName broker currency accountCurrency status isActive",
    },
  });
}

async function findDailyJournal(userId, journalDate) {
  return Journal.findOne({ user: userId, journalDate });
}

async function resolveInPlayTradingAccount(userId, preferredAccountId) {
  if (preferredAccountId) {
    const preferred = await TradingAccount.findOne({
      _id: preferredAccountId,
      userId,
      isArchived: false,
    });
    return preferred;
  }

  const activeAccount = await TradingAccount.findOne({
    userId,
    isActive: true,
    isArchived: false,
  });
  if (activeAccount && isTradingAccountInPlay(activeAccount)) {
    return activeAccount;
  }

  return TradingAccount.findOne({
    userId,
    isArchived: false,
    $or: [{ status: "Active" }, { status: { $exists: false } }],
  }).sort({ createdAt: -1 });
}

function summarizeTrades(trades = []) {
  const totalProfitLoss = trades.reduce(
    (total, trade) => total + Number(trade.profitLoss || 0),
    0,
  );

  return {
    tradesCount: trades.length,
    totalProfitLoss,
    openTrades: trades.filter((trade) => trade.status === "Open").length,
    closedTrades: trades.filter((trade) => ["Closed", "Breakeven"].includes(trade.status)).length,
    winningTrades: trades.filter((trade) => Number(trade.profitLoss || 0) > 0)
      .length,
    losingTrades: trades.filter((trade) => Number(trade.profitLoss || 0) < 0)
      .length,
  };
}

function withJournalStats(journal) {
  const trades = (journal.trades || []).map((trade) =>
    presentTradeForClient(trade),
  );
  return {
    ...journal,
    trades,
    ...summarizeTrades(trades),
  };
}

async function summarizeTradesForReporting(journal, user) {
  const trades = journal.trades || [];
  const reportingCurrency = resolveReportingCurrency(user);
  let totalProfitLossReporting = 0;
  let conversionUnavailableCount = 0;

  await Promise.all(
    trades.map(async (trade) => {
      const account =
        trade.tradingAccount && typeof trade.tradingAccount !== "string"
          ? trade.tradingAccount
          : journal.tradingAccount;
      const nativeCurrency = resolveTradeCurrency(
        trade,
        account,
        resolveAccountCurrency(journal.tradingAccount, reportingCurrency),
      );
      const amount = Number(trade.profitLoss || 0);

      trade.profitLossReporting = null;
      if (amount === 0) {
        trade.profitLossReporting = 0;
        return;
      }

      try {
        const converted = await currencyService.convertClosedTrade({
          amount,
          from: nativeCurrency,
          to: reportingCurrency,
          closedAt: trade.closedAt || journal.journalDate,
        });
        totalProfitLossReporting += converted.amount;
        trade.profitLossReporting = converted.amount;
      } catch {
        conversionUnavailableCount += 1;
      }
    }),
  );

  return {
    ...withJournalStats(journal),
    reportingCurrency,
    totalProfitLossReporting: Number(totalProfitLossReporting.toFixed(2)),
    conversionUnavailableCount,
  };
}

async function populateJournal(journalId) {
  return populateTrades(
    Journal.findById(journalId)
      .select(JOURNAL_LIST_SELECT)
      .populate("tradingAccount", ACCOUNT_LIST_SELECT),
  ).lean();
}

async function getTodayJournalStatusService(userId, startOfDay, endOfDay) {
  const [user, journal, streakResult, noTradeResult] = await Promise.all([
    User.findById(userId).select("preferences reportingCurrency").lean(),
    populateTrades(
      Journal.findOne({
        user: userId,
        journalDate: { $gte: startOfDay, $lte: endOfDay },
      })
        .select("_id journalDate status tradingAccount trades psychology createdAt updatedAt")
        .populate("tradingAccount", ACCOUNT_LIST_SELECT),
    ).lean(),
    getJournalStreakService(userId),
    getTodayNoTradeDayService(userId),
  ]);

  const noTradeDay = noTradeResult.success ? noTradeResult.data?.entry : null;
  const tradeCount = journal?.trades?.length || 0;
  let journalingStatus = "not_started";
  if (journal?.status === "Completed" && tradeCount === 0 && noTradeDay) {
    journalingStatus = "no_trade_day";
  } else if (journal?.status === "Completed") {
    journalingStatus = "review_completed";
  } else if (tradeCount > 0) {
    journalingStatus = "trade_recorded";
  } else if (noTradeDay?.isActive) {
    journalingStatus = "no_trade_day";
  } else if (journal?.psychology?.beforeTrading) {
    journalingStatus = "preparation_recorded";
  } else if (journal) {
    journalingStatus = "day_started";
  }

  return {
    success: true,
    data: {
      hasJournalToday: Boolean(journal),
      journal: journal ? await summarizeTradesForReporting(journal, user) : null,
      streak: streakResult.success ? streakResult.data : null,
      noTradeDay,
      journalingStatus,
    },
  };
}

function parseJournalPage(value) {
  const page = Number.parseInt(String(value ?? "1"), 10);
  return Number.isFinite(page) && page > 0 ? page : 1;
}

function parseJournalLimit(value, { required = false } = {}) {
  if (value === undefined || value === null || value === "") {
    return required ? 10 : null;
  }
  if (String(value).toLowerCase() === "all") return null;
  const limit = Number.parseInt(String(value), 10);
  if (!Number.isFinite(limit) || limit <= 0) return required ? 10 : null;
  return Math.min(limit, 50);
}

function buildJournalSearchFilter(userId, q) {
  const filter = { user: userId };
  const query = String(q || "").trim();
  if (!query) return filter;

  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(escaped, "i");
  filter.$or = [
    { "psychology.beforeTrading": regex },
    { "psychology.afterTrading": regex },
    { "review.lessonLearned": regex },
    { "review.biggestMistake": regex },
    { "review.biggestWin": regex },
  ];
  return filter;
}

async function buildJournalListSummary(userId, user) {
  const journals = await Journal.find({ user: userId })
    .select("_id journalDate trades")
    .populate({
      path: "trades",
      select: "status profitLoss profitLossCurrency closedAt tradingAccount",
      populate: { path: "tradingAccount", select: "currency accountCurrency" },
    })
    .lean();

  const reportingCurrency = resolveReportingCurrency(user);
  let totalProfitLoss = 0;
  let totalProfitLossReporting = 0;
  let conversionUnavailableCount = 0;
  let trades = 0;
  let openTrades = 0;
  let closedTrades = 0;
  let winningTrades = 0;
  let losingTrades = 0;

  for (const journal of journals) {
    const journalTrades = journal.trades || [];
    trades += journalTrades.length;
    for (const trade of journalTrades) {
      const pnl = Number(trade.profitLoss || 0);
      totalProfitLoss += pnl;
      if (trade.status === "Open") openTrades += 1;
      if (["Closed", "Breakeven"].includes(trade.status)) closedTrades += 1;
      if (pnl > 0) winningTrades += 1;
      if (pnl < 0) losingTrades += 1;

      if (pnl === 0) {
        totalProfitLossReporting += 0;
        continue;
      }

      const nativeCurrency = resolveTradeCurrency(
        trade,
        trade.tradingAccount,
        reportingCurrency,
      );
      try {
        const converted = await currencyService.convertClosedTrade({
          amount: pnl,
          from: nativeCurrency,
          to: reportingCurrency,
          closedAt: trade.closedAt || journal.journalDate,
        });
        totalProfitLossReporting += converted.amount;
      } catch {
        conversionUnavailableCount += 1;
        totalProfitLossReporting += pnl;
      }
    }
  }

  return {
    journals: journals.length,
    trades,
    openTrades,
    closedTrades,
    winningTrades,
    losingTrades,
    totalProfitLoss: Number(totalProfitLoss.toFixed(2)),
    totalProfitLossReporting: Number(totalProfitLossReporting.toFixed(2)),
    conversionUnavailableCount,
    reportingCurrency,
  };
}

async function getUserJournalsService(
  userId,
  {
    includeExportFields = false,
    limit = null,
    page = 1,
    q = null,
    includeSummary = false,
  } = {},
) {
  const parsedLimit = parseJournalLimit(limit, { required: false });
  const parsedPage = parseJournalPage(page);
  const filter = buildJournalSearchFilter(userId, q);

  const user = await User.findById(userId)
    .select("preferences reportingCurrency")
    .lean();

  if (parsedLimit == null) {
    const journals = await populateTrades(
      Journal.find(filter)
        .select(
          includeExportFields
            ? `${JOURNAL_LIST_SELECT} tradingPlan tradingStrategy`
            : JOURNAL_LIST_SELECT,
        )
        .populate("tradingAccount", ACCOUNT_LIST_SELECT)
        .sort({ journalDate: -1, createdAt: -1 }),
      includeExportFields,
    ).lean();

    const data = await Promise.all(
      journals.map((journal) => summarizeTradesForReporting(journal, user)),
    );

    return {
      success: true,
      data,
      pagination: null,
      summary: includeSummary ? await buildJournalListSummary(userId, user) : null,
    };
  }

  const skip = (parsedPage - 1) * parsedLimit;
  const [total, journals, summary] = await Promise.all([
    Journal.countDocuments(filter),
    populateTrades(
      Journal.find(filter)
        .select(JOURNAL_LIST_SELECT)
        .populate("tradingAccount", ACCOUNT_LIST_SELECT)
        .sort({ journalDate: -1, createdAt: -1 })
        .skip(skip)
        .limit(parsedLimit),
      false,
    ).lean(),
    includeSummary || parsedPage === 1
      ? buildJournalListSummary(userId, user)
      : Promise.resolve(null),
  ]);

  const data = await Promise.all(
    journals.map((journal) => summarizeTradesForReporting(journal, user)),
  );
  const hasMore = skip + data.length < total;

  return {
    success: true,
    data,
    pagination: {
      page: parsedPage,
      limit: parsedLimit,
      total,
      hasMore,
      nextPage: hasMore ? parsedPage + 1 : null,
    },
    summary,
  };
}

async function getJournalByIdService(journalId, userId) {
  const ownedJournal = await Journal.findOne({ _id: journalId, user: userId });
  if (!ownedJournal) {
    return { success: false, statusCode: 404, message: "Journal not found." };
  }

  const [user, populated] = await Promise.all([
    User.findById(userId).select("preferences reportingCurrency").lean(),
    populateJournal(journalId),
  ]);
  return { success: true, data: await summarizeTradesForReporting(populated, user) };
}

async function createJournalService(data, userId, journalDate) {
  const existingJournal = await findDailyJournal(userId, journalDate);
  if (existingJournal) {
    const populated = await populateJournal(existingJournal._id);
    return {
      success: true,
      data: withJournalStats(populated),
    };
  }

  const result = validateJournalInput(data);

  if (!result.isValid) {
    return { success: false, statusCode: 400, message: result.errors.join(" ") };
  }

  const tradingAccount = await resolveInPlayTradingAccount(
    userId,
    result.data.tradingAccount,
  );

  if (!tradingAccount) {
    return {
      success: false,
      statusCode: 404,
      message: "Create a trading account before starting your day.",
    };
  }

  if (!isTradingAccountInPlay(tradingAccount)) {
    return {
      success: false,
      statusCode: 400,
      message:
        "This trading account has passed or been breached. Create a new account before starting your day.",
    };
  }

  await setActiveTradingAccount(userId, tradingAccount._id);

  const activePlan =
    result.data.tradingPlan ||
    (
      await TradingPlan.findOne({
        userId,
        tradingAccount: tradingAccount._id,
        status: "Active",
        validFrom: { $lte: journalDate },
        validUntil: { $gt: journalDate },
      })
        .sort({ version: -1 })
        .select("_id")
        .lean()
    )?._id;

  try {
    const journal = await Journal.create({
      user: userId,
      ...result.data,
      tradingAccount: tradingAccount._id,
      ...(activePlan ? { tradingPlan: activePlan } : {}),
      journalDate,
    });

    await User.findByIdAndUpdate(userId, {
      $inc: { "stats.totalJournals": 1 },
    });

    // Empty "start day" shells do not earn a streak. A meaningful prep note does.
    const beforeTrading = result.data?.psychology?.beforeTrading || "";
    let newlyEarned = [];
    if (String(beforeTrading).trim().length >= MIN_NOTE_CHARS) {
      await recordQualifyingJournalActivity(userId, new Date());
      newlyEarned = (await syncAchievementsAfterActivity(userId)).newlyEarned;
    }

    const populatedJournal = await populateJournal(journal._id);

    return {
      success: true,
      data: {
        ...populatedJournal,
        tradesCount: 0,
      },
      newlyEarned,
    };
  } catch (err) {
    if (err.code === 11000) {
      const duplicate = await findDailyJournal(userId, journalDate);
      const populated = duplicate ? await populateJournal(duplicate._id) : null;
      return {
        success: true,
        data: populated
          ? withJournalStats(populated)
          : { tradesCount: 0 },
      };
    }

    throw err;
  }
}

async function createJournalTradeService(journalId, data, userId) {
  const result = validateTradeInput(data);

  if (!result.isValid) {
    return { success: false, statusCode: 400, message: result.errors.join(" ") };
  }

  const journal = await Journal.findOne({ _id: journalId, user: userId });

  if (!journal) {
    return {
      success: false,
      statusCode: 404,
      message: "Start today's journal before creating a trade.",
    };
  }

  if (journal.status === "Completed") {
    return {
      success: false,
      statusCode: 400,
      message: "This journal is closed. Open journals accept new trades.",
    };
  }

  const activeNoTrade = await getActiveNoTradeLockForDay(userId, new Date());
  if (activeNoTrade) {
    return {
      success: false,
      statusCode: 409,
      code: "NO_TRADE_DAY_ACTIVE",
      message:
        "Today is locked as a no-trade day. Lift the no-trade lock before logging a trade.",
    };
  }

  const tradingAccount = await resolveInPlayTradingAccount(
    userId,
    result.data.tradingAccount || journal.tradingAccount,
  );

  if (!tradingAccount) {
    return {
      success: false,
      statusCode: 400,
      message: "Create a trading account before logging a trade.",
    };
  }

  if (!isTradingAccountInPlay(tradingAccount)) {
    return {
      success: false,
      statusCode: 400,
      message:
        "This trading account has passed or been breached. Create a new account before taking another trade. Today's journal stays open.",
    };
  }

  if (tradingAccount.isActive !== true) {
    await setActiveTradingAccount(userId, tradingAccount._id);
    tradingAccount.isActive = true;
  }

  const accountCurrency = resolveAccountCurrency(tradingAccount);
  const setup = await calculateTradeSetup({
    symbol: result.data.symbol,
    instrument: result.data.instrument,
    direction: result.data.direction,
    entryPrice: result.data.entryPrice,
    stopLoss: result.data.stopLoss,
    takeProfit: result.data.takeProfit,
    plannedRR: result.data.plannedRR,
    riskPercentage: result.data.riskPercentage,
    lotSize: result.data.lotSize,
    targetMode: result.data.targetMode,
    sizingMode: result.data.sizingMode,
    equity: tradingAccount.currentEquity,
    balance: tradingAccount.currentBalance,
    accountCurrency,
  });

  // Prefer calculated values, but never block a valid manual entry when auto-size fails.
  let calculated = setup.values;
  if (!setup.success) {
    const manualLot = Number(result.data.lotSize);
    const canFallback =
      Number.isFinite(manualLot) &&
      manualLot > 0 &&
      Number.isFinite(Number(result.data.takeProfit) || Number(calculated?.takeProfit)) &&
      Number.isFinite(Number(result.data.plannedRR) || Number(calculated?.plannedRR));

    if (!canFallback) {
      return {
        success: false,
        statusCode: 400,
        message:
          setup.errors.join(" ") ||
          "Unable to calculate a valid trade setup. Enter size and target manually, then try again.",
        calculation: setup,
      };
    }

    calculated = {
      ...calculated,
      symbol: result.data.symbol,
      instrument: result.data.instrument,
      direction: result.data.direction,
      entryPrice: result.data.entryPrice,
      stopLoss: result.data.stopLoss,
      takeProfit: calculated?.takeProfit ?? result.data.takeProfit,
      plannedRR: calculated?.plannedRR ?? result.data.plannedRR,
      riskPercentage: result.data.riskPercentage,
      lotSize: manualLot,
      targetMode: result.data.targetMode || "rr",
      sizingMode: "manual",
      sizingConfidence: "manual",
      sizingNote: "Saved with manually entered size after auto-calculation failed.",
      riskAmount: calculated?.riskAmount ?? null,
      estimatedReward: calculated?.estimatedReward ?? null,
    };
  }

  const trade = await Trade.create({
    symbol: calculated.symbol,
    instrument: calculated.instrument,
    direction: calculated.direction,
    entryPrice: calculated.entryPrice,
    stopLoss: calculated.stopLoss,
    takeProfit: calculated.takeProfit,
    lotSize: calculated.lotSize,
    requestedLotSize:
      result.data.requestedLotSize ?? calculated.lotSize ?? null,
    remainingLotSize:
      result.data.remainingLotSize ?? calculated.lotSize ?? null,
    riskPercentage: calculated.riskPercentage,
    plannedRR: calculated.plannedRR,
    plannedRiskAmount: calculated.riskAmount,
    estimatedRewardAmount: calculated.estimatedReward,
    targetMode: calculated.targetMode,
    sizingMode: calculated.sizingMode,
    sizingConfidence: calculated.sizingConfidence,
    calculationMeta: {
      warnings: setup.warnings,
      stopDistance: calculated.stopDistance,
      riskBasis: calculated.riskBasis,
      riskBasisValue: calculated.riskBasisValue,
      estimatedRiskAtStop: calculated.estimatedRiskAtStop,
      sizingNote: calculated.sizingNote,
      fx: calculated.fx,
      instrumentSpec: calculated.instrumentSpec,
      calculatedAt: new Date().toISOString(),
    },
    status: result.data.status,
    session: result.data.session,
    customSessionLabel: result.data.customSessionLabel || "",
    orderType: result.data.orderType || "market",
    strategyLabel: result.data.strategyLabel || "",
    setup: result.data.setup || {},
    openedAt: result.data.openedAt,
    notes: result.data.notes,
    screenshots: result.data.screenshots,
    user: userId,
    journal: journal._id,
    tradingAccount: tradingAccount._id,
    profitLossCurrency: accountCurrency,
  });

  journal.trades.push(trade._id);
  await journal.save();
  await attachTradeToActiveAccount(tradingAccount, trade._id);
  await User.findByIdAndUpdate(userId, {
    $inc: { "stats.totalTrades": 1 },
  });

  // Saving a real trade is meaningful journaling for the day.
  const activityAt = new Date();
  await recordQualifyingJournalActivity(userId, activityAt);
  // If the trader earlier declared a no-trade day, keep the record but mark it superseded.
  await markNoTradeDaySupersededByTrade(userId, activityAt);
  const { newlyEarned } = await syncAchievementsAfterActivity(userId);

  runBehaviourDetectionSafe(() =>
    applyTradeBehaviourFlags({
      userId,
      journal,
      trade,
      event: "trade_open",
    }),
  );

  return {
    success: true,
    data: trade,
    attachedToAccount: Boolean(tradingAccount.isActive),
    newlyEarned,
  };
}

function estimateProfitLoss(trade, exitPrice, account) {
  const risk = Math.abs(Number(trade.entryPrice) - Number(trade.stopLoss));
  const move =
    trade.direction === "short"
      ? Number(trade.entryPrice) - Number(exitPrice)
      : Number(exitPrice) - Number(trade.entryPrice);

  if (!risk) {
    return { profitLoss: 0, achievedRR: 0 };
  }

  const achievedRR = Number((move / risk).toFixed(2));
  const accountBalance = Number(account?.currentBalance || 0);
  const riskAmount = accountBalance
    ? accountBalance * (Number(trade.riskPercentage || 0) / 100)
    : 0;
  const profitLoss = Number(
    (achievedRR * (riskAmount || Math.abs(move))).toFixed(2),
  );

  return { profitLoss, achievedRR };
}

async function closeJournalTradeService(journalId, tradeId, data, userId) {
  const result = validateCloseTradeInput(data);

  if (!result.isValid) {
    return { success: false, statusCode: 400, message: result.errors.join(" ") };
  }

  const journal = await Journal.findOne({ _id: journalId, user: userId });
  if (!journal) {
    return { success: false, statusCode: 404, message: "Journal not found." };
  }

  const trade = await Trade.findOne({
    _id: tradeId,
    journal: journalId,
    user: userId,
  });

  if (!trade) {
    return { success: false, statusCode: 404, message: "Trade not found." };
  }

  if (trade.status !== "Open") {
    return {
      success: false,
      statusCode: 400,
      message: "This trade is already closed.",
    };
  }

  if (["ctrader", "metatrader"].includes(trade.source)) {
    return {
      success: false,
      statusCode: 409,
      message: "Broker trades are updated through broker sync.",
    };
  }
  if (trade.openedAt && result.data.closedAt < new Date(trade.openedAt)) {
    return {
      success: false,
      statusCode: 400,
      message: "Closed date cannot be before the trade opened.",
    };
  }

  const account = await TradingAccount.findOne({
    _id: trade.tradingAccount || journal.tradingAccount,
    userId,
  }).select("currentBalance currency accountCurrency");
  const rawRemaining = Number(trade.remainingLotSize);
  const rawLotSize = Number(trade.lotSize);
  const hasKnownVolume =
    Number.isFinite(rawRemaining) || Number.isFinite(rawLotSize);
  const currentRemaining = Number.isFinite(rawRemaining)
    ? rawRemaining
    : Number.isFinite(rawLotSize)
      ? rawLotSize
      : null;
  const requestedClosedLotSize =
    result.data.closedLotSize !== undefined
      ? Number(result.data.closedLotSize)
      : undefined;
  if (
    requestedClosedLotSize !== undefined &&
    (!Number.isFinite(requestedClosedLotSize) || requestedClosedLotSize <= 0)
  ) {
    return {
      success: false,
      statusCode: 400,
      message: "Closed volume must be greater than zero.",
    };
  }
  if (
    hasKnownVolume &&
    requestedClosedLotSize !== undefined &&
    requestedClosedLotSize - currentRemaining > 1e-8
  ) {
    return {
      success: false,
      statusCode: 400,
      message: "Closed volume cannot exceed the remaining open volume.",
    };
  }
  if (result.data.isPartial && !hasKnownVolume && requestedClosedLotSize === undefined) {
    return {
      success: false,
      statusCode: 400,
      message: "Closed volume is required for a partial close.",
    };
  }

  const closedLotSize = hasKnownVolume
    ? requestedClosedLotSize !== undefined
      ? requestedClosedLotSize
      : currentRemaining
    : requestedClosedLotSize;
  const isPartial =
    Boolean(result.data.isPartial) ||
    (hasKnownVolume &&
      Number.isFinite(closedLotSize) &&
      closedLotSize < currentRemaining - 1e-8);
  if (isPartial && (!Number.isFinite(closedLotSize) || closedLotSize <= 0)) {
    return {
      success: false,
      statusCode: 400,
      message: "Closed volume must be greater than zero.",
    };
  }
  const estimated = estimateProfitLoss(trade, result.data.exitPrice, account);
  const sliceRatio =
    hasKnownVolume &&
    Number.isFinite(currentRemaining) &&
    currentRemaining > 0 &&
    Number.isFinite(closedLotSize)
      ? closedLotSize / currentRemaining
      : 1;
  const estimatedSlice =
    Number.isFinite(estimated.profitLoss)
      ? estimated.profitLoss * sliceRatio
      : estimated.profitLoss;
  const profitLoss =
    result.data.profitLoss !== undefined
      ? result.data.profitLoss
      : result.data.status === "Cancelled"
        ? 0
        : result.data.status === "Breakeven"
          ? 0
          : estimatedSlice;
  const achievedRR =
    result.data.achievedRR !== undefined
      ? result.data.achievedRR
      : result.data.status === "Cancelled" || result.data.status === "Breakeven"
        ? 0
        : estimated.achievedRR;

  const remainingLotSize =
    hasKnownVolume && Number.isFinite(closedLotSize)
      ? Math.max(0, currentRemaining - closedLotSize)
      : isPartial
        ? null
        : 0;
  const nextStatus = isPartial ? "Open" : result.data.status;
  const previousProfitLoss = Number(trade.profitLoss || 0);
  const nextProfitLoss =
    previousProfitLoss + Number(profitLoss || 0);
  const partialCloses = Array.isArray(trade.partialCloses)
    ? [...trade.partialCloses]
    : [];
  if (isPartial || partialCloses.length) {
    partialCloses.push({
      closedAt: result.data.closedAt,
      exitPrice: result.data.exitPrice,
      closedLotSize: Number.isFinite(closedLotSize) ? closedLotSize : 0,
      profitLoss,
      notes: result.data.notes || "",
      createdAt: new Date(),
    });
  }

  const updates = {
    exitPrice: result.data.exitPrice,
    status: nextStatus,
    closedAt: isPartial ? trade.closedAt || null : result.data.closedAt,
    profitLoss: nextProfitLoss,
    profitLossCurrency:
      trade.profitLossCurrency || account?.accountCurrency || account?.currency,
    achievedRR,
    ...(remainingLotSize !== null ? { remainingLotSize } : {}),
    ...(result.data.pips !== undefined ? { pips: result.data.pips } : {}),
    ...(result.data.closeReason ? { closeReason: result.data.closeReason } : {}),
    ...(result.data.exitFollowedPlan
      ? { exitFollowedPlan: result.data.exitFollowedPlan }
      : {}),
    ...(result.data.hitTakeProfit !== undefined
      ? { hitTakeProfit: result.data.hitTakeProfit }
      : {}),
    ...(result.data.hitStopLoss !== undefined
      ? { hitStopLoss: result.data.hitStopLoss }
      : {}),
    ...(partialCloses.length ? { partialCloses } : {}),
  };
  if (result.data.notes) {
    updates.notes = [trade.notes, result.data.notes].filter(Boolean).join("\n");
  }

  // Claim the open trade atomically so a repeated request cannot apply P/L twice.
  const closedTrade = await Trade.findOneAndUpdate(
    { _id: tradeId, journal: journalId, user: userId, status: "Open" },
    { $set: updates },
    { new: true, runValidators: true },
  );
  if (!closedTrade) {
    return {
      success: false,
      statusCode: 409,
      message: "This trade is already closed.",
    };
  }

  const tradingAccount = await applyClosedTradeToAccount({
    accountId: trade.tradingAccount || journal.tradingAccount,
    userId,
    profitLoss,
  });

  runBehaviourDetectionSafe(() =>
    applyTradeBehaviourFlags({
      userId,
      journal,
      trade: closedTrade,
      event: isPartial ? "trade_partial_close" : "trade_close",
    }),
  );

  return {
    success: true,
    data: closedTrade,
    tradingAccount,
    partialClose: isPartial,
    reviewRequired: !isPartial && nextStatus !== "Cancelled",
  };
}

async function completeJournalService(journalId, data, userId) {
  const result = validateCompleteJournalInput(data);

  if (!result.isValid) {
    return { success: false, statusCode: 400, message: result.errors.join(" ") };
  }

  if (!journalId) {
    return {
      success: false,
      statusCode: 400,
      message: "Start today's journal before closing it.",
    };
  }

  const journal = await Journal.findOne({ _id: journalId, user: userId });
  if (!journal) {
    return {
      success: false,
      statusCode: 404,
      message: "Journal not found. Create a journal for this day before closing it.",
    };
  }

  if (journal.status === "Completed") {
    return {
      success: false,
      statusCode: 400,
      message: "This journal is already closed.",
    };
  }

  journal.psychology = {
    ...(journal.psychology?.toObject?.() || journal.psychology || {}),
    ...result.data.psychology,
  };
  journal.review = {
    ...(journal.review?.toObject?.() || journal.review || {}),
    ...result.data.review,
  };
  journal.discipline = {
    ...(journal.discipline?.toObject?.() || journal.discipline || {}),
    ...result.data.discipline,
  };
  const mergedDiscipline = validateCompleteJournalInput(
    journal.discipline?.toObject?.() || journal.discipline || {},
  ).data.discipline;
  if (mergedDiscipline.score !== undefined) journal.discipline.score = mergedDiscipline.score;
  journal.status = "Completed";
  await journal.save();

  // Completing the day review earns the streak even on a deliberate no-trade day.
  await recordQualifyingJournalActivity(userId, new Date());
  const { newlyEarned } = await syncAchievementsAfterActivity(userId);

  runBehaviourDetectionSafe(() =>
    applyJournalBehaviourFlags({
      userId,
      journal,
    }),
  );

  const populated = await populateJournal(journalId);
  let analysis = null;

  try {
    const canUseAi = await userCanUseJuvoAi(userId);
    if (!canUseAi) {
      const refreshed = await populateJournal(journalId);
      return {
        success: true,
        data: {
          ...withJournalStats(refreshed),
          analysis,
        },
        newlyEarned,
      };
    }

    const aiResult = await analyzeJournalWithAi(populated);
    if (aiResult.summary || aiResult.feedback) {
      journal.ai = {
        summary: aiResult.summary,
        feedback: aiResult.feedback,
      };
      if (aiResult.analysis?.disciplineScore && !journal.discipline.score) {
        journal.discipline.score = aiResult.analysis.disciplineScore;
      }
      await journal.save();
      analysis = aiResult.analysis;

      const insights = Array.isArray(aiResult.analysis?.insights)
        ? aiResult.analysis.insights.slice(0, 4)
        : [];
      if (insights.length) {
        await BehaviouralInsight.insertMany(
          insights.map((insight) => ({
            user: userId,
            journal: journal._id,
            title: insight.title,
            body: insight.body,
            category: insight.category || "discipline",
            score: insight.score,
            source: "ai",
          })),
        );
      }
    }
  } catch {
    // Journal completion should succeed even if AI is unavailable.
  }

  const refreshed = await populateJournal(journalId);
  return {
    success: true,
    data: {
      ...withJournalStats(refreshed),
      analysis,
    },
    newlyEarned,
  };
}

async function previewJournalTradeService(data = {}, userId) {
  const tradingAccount = await resolveInPlayTradingAccount(
    userId,
    data.tradingAccount,
  );

  if (!tradingAccount) {
    return {
      success: false,
      statusCode: 400,
      message: "Select a trading account before calculating size.",
    };
  }

  const setup = await calculateTradeSetup({
    symbol: data.symbol,
    instrument: data.instrument,
    direction: data.direction,
    entryPrice: data.entryPrice,
    stopLoss: data.stopLoss,
    takeProfit: data.takeProfit,
    plannedRR: data.plannedRR,
    riskPercentage: data.riskPercentage,
    lotSize: data.lotSize,
    targetMode: data.targetMode || "rr",
    sizingMode: data.sizingMode || "auto",
    equity: tradingAccount.currentEquity,
    balance: tradingAccount.currentBalance,
    accountCurrency: resolveAccountCurrency(tradingAccount),
  });

  return {
    success: true,
    data: {
      ...setup,
      account: {
        id: String(tradingAccount._id),
        currency: resolveAccountCurrency(tradingAccount),
        currentEquity: tradingAccount.currentEquity,
        currentBalance: tradingAccount.currentBalance,
      },
    },
  };
}

async function submitTradeReviewService(journalId, tradeId, data, userId) {
  const result = validateTradeReviewInput(data);
  if (!result.isValid) {
    return { success: false, statusCode: 400, message: result.errors.join(" ") };
  }

  const trade = await Trade.findOne({
    _id: tradeId,
    journal: journalId,
    user: userId,
  });
  if (!trade) {
    return { success: false, statusCode: 404, message: "Trade not found." };
  }
  if (trade.status === "Open") {
    return {
      success: false,
      statusCode: 400,
      message: "Close the trade before submitting a post-trade review.",
    };
  }

  const now = new Date();
  if (result.data.skip) {
    trade.postTradeReview = {
      ...(trade.postTradeReview?.toObject?.() || trade.postTradeReview || {}),
      skippedAt: now,
    };
    await trade.save();
    return {
      success: true,
      data: trade,
      skipped: true,
    };
  }

  trade.postTradeReview = {
    completedAt: now,
    skippedAt: null,
    emotionsBefore: result.data.emotionsBefore,
    emotionsDuring: result.data.emotionsDuring,
    emotionsAfter: result.data.emotionsAfter,
    customEmotion: result.data.customEmotion,
    followedTradingPlan: result.data.followedTradingPlan,
    respectedRisk: result.data.respectedRisk,
    followedStrategy: result.data.followedStrategy,
    enteredForRightReasons: result.data.enteredForRightReasons,
    exitedAccordingToPlan: result.data.exitedAccordingToPlan,
    impulsiveDecisions: result.data.impulsiveDecisions,
    whyEntered: result.data.whyEntered,
    whyClosed: result.data.whyClosed,
    whatWentWell: result.data.whatWentWell,
    whatCouldImprove: result.data.whatCouldImprove,
    lessonLearned: result.data.lessonLearned,
    wouldTakeAgain: result.data.wouldTakeAgain,
    notes: result.data.notes,
  };

  if (
    result.data.exitedAccordingToPlan &&
    !trade.exitFollowedPlan
  ) {
    trade.exitFollowedPlan = result.data.exitedAccordingToPlan;
  }

  await trade.save();

  const journal = await Journal.findOne({ _id: journalId, user: userId });
  if (journal) {
    runBehaviourDetectionSafe(() =>
      applyTradeBehaviourFlags({
        userId,
        journal,
        trade,
        event: "trade_review",
      }),
    );
  }

  return {
    success: true,
    data: trade,
    skipped: false,
  };
}

export {
  closeJournalTradeService,
  completeJournalService,
  createJournalService,
  createJournalTradeService,
  getJournalByIdService,
  getTodayJournalStatusService,
  getUserJournalsService,
  previewJournalTradeService,
  submitTradeReviewService,
};
