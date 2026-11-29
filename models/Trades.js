import mongoose from "mongoose";

const tradeSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    journal: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Journal",
      required: true,
      index: true,
    },

    tradingAccount: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "TradingAccount",
      required: true,
      index: true,
    },

    symbol: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
    },

    instrument: {
      type: String,
      enum: ["forex", "stocks", "crypto", "commodities", "indices","others"],
      required: true,
    },

    direction: {
      type: String,
      enum: ["long", "short"],
      required: true,
    },

    entryPrice: {
      type: Number,
      required: true,
    },

    exitPrice: {
      type: Number,
    },

    stopLoss: {
      type: Number,
      required() { return this.source === "manual"; },
    },

    takeProfit: {
      type: Number,
      required() { return this.source === "manual"; },
    },

    lotSize: {
      type: Number,
      required: true,
    },

    riskPercentage: {
      type: Number,
      required() { return this.source === "manual"; },
    },

    plannedRR: {
      type: Number,
      required() { return this.source === "manual"; },
    },

    // Planned setup metadata (not realized P/L).
    plannedRiskAmount: {
      type: Number,
      default: null,
    },
    estimatedRewardAmount: {
      type: Number,
      default: null,
    },
    targetMode: {
      type: String,
      enum: ["rr", "price"],
      default: "rr",
    },
    sizingMode: {
      type: String,
      enum: ["auto", "manual"],
      default: "manual",
    },
    sizingConfidence: {
      type: String,
      enum: ["high", "approximate", "manual", "unavailable"],
      default: null,
    },
    calculationMeta: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    achievedRR: Number,

    profitLoss: {
      type: Number,
      default: 0,
    },

    profitLossCurrency: {
      type: String,
      uppercase: true,
      trim: true,
      default: null,
    },

    normalizedProfitLoss: {
      amount: Number,
      currency: {
        type: String,
        uppercase: true,
        trim: true,
      },
      rate: Number,
      rateAt: Date,
      source: String,
      unavailableReason: String,
    },

    pips: Number,

    status: {
      type: String,
      enum: ["Open", "Closed", "Breakeven", "Cancelled"],
      default: "Open",
    },

    session: {
      type: String,
      enum: ["Asian", "Sydney", "Tokyo", "London", "New York", "Custom"],
    },

    customSessionLabel: {
      type: String,
      trim: true,
      maxlength: 80,
      default: "",
    },

    orderType: {
      type: String,
      enum: ["market", "limit", "stop", "stop_limit", "other"],
      default: "market",
    },

    strategyLabel: {
      type: String,
      trim: true,
      maxlength: 120,
      default: "",
    },

    setup: {
      higherTimeframeBias: {
        type: String,
        enum: ["bullish", "bearish", "ranging", "unclear", ""],
        default: "",
      },
      marketStructure: {
        type: String,
        trim: true,
        maxlength: 200,
        default: "",
      },
      entryTimeframe: {
        type: String,
        trim: true,
        maxlength: 20,
        default: "",
      },
      analysisTimeframe: {
        type: String,
        trim: true,
        maxlength: 20,
        default: "",
      },
      pointOfInterest: {
        type: String,
        trim: true,
        maxlength: 200,
        default: "",
      },
      entryConfirmation: {
        type: String,
        trim: true,
        maxlength: 300,
        default: "",
      },
      confluences: {
        type: [String],
        default: [],
      },
      entryReason: {
        type: String,
        trim: true,
        maxlength: 1000,
        default: "",
      },
      tradeThesis: {
        type: String,
        trim: true,
        maxlength: 2000,
        default: "",
      },
    },

    requestedLotSize: {
      type: Number,
      default: null,
    },

    remainingLotSize: {
      type: Number,
      default: null,
    },

    partialCloses: [
      {
        closedAt: { type: Date, required: true },
        exitPrice: { type: Number, required: true },
        closedLotSize: { type: Number, required: true },
        profitLoss: { type: Number, default: 0 },
        notes: { type: String, trim: true, maxlength: 500, default: "" },
        createdAt: { type: Date, default: Date.now },
      },
    ],

    closeReason: {
      type: String,
      enum: [
        "take_profit",
        "stop_loss",
        "manual_plan",
        "manual_impulse",
        "time_based",
        "news",
        "broker_stop",
        "partial_then_runner",
        "other",
        "",
      ],
      default: "",
    },

    hitTakeProfit: {
      type: Boolean,
      default: null,
    },

    hitStopLoss: {
      type: Boolean,
      default: null,
    },

    exitFollowedPlan: {
      type: String,
      enum: ["yes", "partially", "no", "not_applicable", ""],
      default: "",
    },

    postTradeReview: {
      completedAt: { type: Date, default: null },
      skippedAt: { type: Date, default: null },
      emotionsBefore: { type: [String], default: [] },
      emotionsDuring: { type: [String], default: [] },
      emotionsAfter: { type: [String], default: [] },
      customEmotion: { type: String, trim: true, maxlength: 80, default: "" },
      followedTradingPlan: {
        type: String,
        enum: ["yes", "partially", "no", "not_applicable", ""],
        default: "",
      },
      respectedRisk: {
        type: String,
        enum: ["yes", "partially", "no", "not_applicable", ""],
        default: "",
      },
      followedStrategy: {
        type: String,
        enum: ["yes", "partially", "no", "not_applicable", ""],
        default: "",
      },
      enteredForRightReasons: {
        type: String,
        enum: ["yes", "partially", "no", "not_applicable", ""],
        default: "",
      },
      exitedAccordingToPlan: {
        type: String,
        enum: ["yes", "partially", "no", "not_applicable", ""],
        default: "",
      },
      impulsiveDecisions: {
        type: String,
        enum: ["yes", "partially", "no", "not_applicable", ""],
        default: "",
      },
      whyEntered: { type: String, trim: true, maxlength: 1000, default: "" },
      whyClosed: { type: String, trim: true, maxlength: 1000, default: "" },
      whatWentWell: { type: String, trim: true, maxlength: 1000, default: "" },
      whatCouldImprove: {
        type: String,
        trim: true,
        maxlength: 1000,
        default: "",
      },
      lessonLearned: { type: String, trim: true, maxlength: 1000, default: "" },
      wouldTakeAgain: {
        type: String,
        enum: ["yes", "no", "depends", ""],
        default: "",
      },
      notes: { type: String, trim: true, maxlength: 2000, default: "" },
    },

    aiTradeAnalysis: {
      generatedAt: { type: Date, default: null },
      summary: { type: String, trim: true, maxlength: 2000, default: "" },
      strengths: { type: [String], default: [] },
      improvements: { type: [String], default: [] },
      planObservations: { type: [String], default: [] },
      riskObservations: { type: [String], default: [] },
      behaviouralObservations: { type: [String], default: [] },
      lessons: { type: [String], default: [] },
      recommendations: { type: [String], default: [] },
      planSuggestionHints: { type: [mongoose.Schema.Types.Mixed], default: [] },
      contentHash: { type: String, trim: true, default: "" },
    },

    openedAt: Date,

    closedAt: Date,

    screenshots: [
      {
        type: String,
      },
    ],

    screenshotAnalysis: {
      publicId: {
        type: String,
        trim: true,
      },
      mimeType: {
        type: String,
        trim: true,
      },
      bytes: Number,
      status: {
        type: String,
        enum: ["processing", "ready", "failed"],
      },
      model: {
        type: String,
        trim: true,
      },
      startedAt: Date,
      analyzedAt: Date,
      review: {
        chartObservations: String,
        marketStructure: String,
        setupAnalysis: String,
        entryExitReview: String,
        riskManagement: String,
        whatWentWell: String,
        whatCouldBeImproved: String,
        keyLesson: String,
        confidenceAndLimitations: String,
      },
    },

    notes: String,

    source: {
      type: String,
      enum: ["manual", "ctrader", "metatrader"],
      default: "manual",
      index: true,
    },

    externalId: {
      type: String,
      trim: true,
      index: true,
    },

    externalPositionId: {
      type: String,
      trim: true,
    },

    externalOrderId: {
      type: String,
      trim: true,
    },

    brokerConnection: { type: mongoose.Schema.Types.ObjectId, ref: "BrokerConnection" },
    platform: String,
    externalDealId: String,
    commission: Number,
    swap: Number,
    fee: Number,
    brokerMetadata: { magic: String, comment: String, origin: String, partialClose: Boolean },

    rawSource: {
      type: mongoose.Schema.Types.Mixed,
      select: false,
    },

    behaviourFlags: [
      {
        challenge: {
          type: String,
          enum: [
            "fomo",
            "revenge_trading",
            "overtrading",
            "impatience",
            "poor_risk_management",
            "emotional_trading",
            "lack_of_discipline",
            "inconsistent_strategy",
            "overconfidence",
          ],
          required: true,
        },
        source: {
          type: String,
          enum: ["auto", "manual"],
          default: "auto",
        },
        confidence: {
          type: Number,
          min: 0,
          max: 1,
          default: 0.5,
        },
        confirmed: {
          type: Boolean,
          default: null,
        },
        dismissedAt: {
          type: Date,
          default: null,
        },
        evidence: {
          kind: { type: String, trim: true, maxlength: 60 },
          description: { type: String, trim: true, maxlength: 300 },
          observedAt: Date,
          metrics: mongoose.Schema.Types.Mixed,
        },
        createdAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
  },
  {
    _id: true,
    autoIndex: false,
  },
);

tradeSchema.index(
  { user: 1, source: 1, externalId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      source: "ctrader",
      externalId: { $type: "string" },
    },
  },
);

tradeSchema.index({ user: 1, source: 1, externalId: 1 }, {
  name: "metatrader_trade_identity", unique: true,
  partialFilterExpression: { source: "metatrader", externalId: { $type: "string" } },
});

const Trade = mongoose.model("Trade", tradeSchema);

export default Trade;
