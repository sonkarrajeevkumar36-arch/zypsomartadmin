import React, { useMemo, useState } from "react";
import {
  BarChart3,
  Download,
  IndianRupee,
  Package,
  RefreshCcw,
  ShoppingBag,
  ShoppingCart,
  TrendingUp
} from "lucide-react";
import { Order, Product } from "../types";

interface AnalyticsViewProps {
  orders: Order[];
  products: Product[];
  searchQuery: string;
  getTimestampMs: (val: any) => number;
  normalizeStatus: (
    rawStatus?: string,
    rawType?: string,
    rawReturnStatus?: string
  ) => string;
  onRefresh: () => void;
  onNavigateToOrders: () => void;
}

type DateRangeOption = "7d" | "14d" | "30d" | "all";
type ProductRankMetric = "revenue" | "units";

interface DailyBucket {
  dateKey: string;
  label: string;
  fullLabel: string;
  revenue: number;
  totalOrders: number;
  deliveredOrders: number;
  cancelledOrders: number;
  activeOrders: number;
}

interface ProductStat {
  key: string;
  name: string;
  category: string;
  unitsSold: number;
  revenue: number;
  orderCount: number;
}

const formatINR = (amount: number): string => {
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
};

const formatCompactINR = (amount: number): string => {
  if (amount >= 100000) return `₹${(amount / 100000).toFixed(1)}L`;
  if (amount >= 1000) return `₹${(amount / 1000).toFixed(amount >= 10000 ? 0 : 1)}k`;
  return `₹${Math.round(amount)}`;
};

const toLocalDateKey = (ms: number): string => {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

const formatShortDate = (dateKey: string): string => {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  return dt.toLocaleDateString("en-IN", { month: "short", day: "numeric" });
};

const formatFullDate = (dateKey: string): string => {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  return dt.toLocaleDateString("en-IN", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric"
  });
};

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  orders,
  products,
  searchQuery,
  getTimestampMs,
  normalizeStatus,
  onRefresh,
  onNavigateToOrders
}) => {
  const [dateRange, setDateRange] = useState<DateRangeOption>("14d");
  const [includeCancelled, setIncludeCancelled] = useState(false);
  const [productRankBy, setProductRankBy] = useState<ProductRankMetric>("revenue");
  const [hoveredRevIdx, setHoveredRevIdx] = useState<number | null>(null);
  const [hoveredVolIdx, setHoveredVolIdx] = useState<number | null>(null);

  const productCatalogMap = useMemo(() => {
    const map = new Map<string, Product>();
    products.forEach((p) => {
      if (p.name) map.set(p.name.trim().toLowerCase(), p);
    });
    return map;
  }, [products]);

  const analyticsData = useMemo(() => {
    const now = new Date();
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();

    let rangeStartMs = 0;
    let dayCount = 14;
    if (dateRange === "7d") {
      dayCount = 7;
      rangeStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime();
    } else if (dateRange === "14d") {
      dayCount = 14;
      rangeStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 13).getTime();
    } else if (dateRange === "30d") {
      dayCount = 30;
      rangeStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29).getTime();
    }

    const filteredOrders = orders.filter((order) => {
      const ts = getTimestampMs(order.createdAt);
      if (dateRange === "all") return true;
      return ts >= rangeStartMs && ts <= todayEnd;
    });

    // Determine date buckets
    const bucketMap = new Map<string, DailyBucket>();

    if (dateRange !== "all") {
      for (let i = dayCount - 1; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        const key = toLocalDateKey(d.getTime());
        bucketMap.set(key, {
          dateKey: key,
          label: formatShortDate(key),
          fullLabel: formatFullDate(key),
          revenue: 0,
          totalOrders: 0,
          deliveredOrders: 0,
          cancelledOrders: 0,
          activeOrders: 0
        });
      }
    } else if (filteredOrders.length > 0) {
      const timestamps = filteredOrders
        .map((o) => getTimestampMs(o.createdAt))
        .filter((t) => t > 0);
      const minTs = timestamps.length > 0 ? Math.min(...timestamps) : now.getTime();
      const startDate = new Date(minTs);
      startDate.setHours(0, 0, 0, 0);
      const endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const diffDays = Math.min(
        90,
        Math.max(1, Math.round((endDate.getTime() - startDate.getTime()) / (24 * 60 * 60 * 1000)) + 1)
      );
      for (let i = diffDays - 1; i >= 0; i--) {
        const d = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate() - i);
        const key = toLocalDateKey(d.getTime());
        bucketMap.set(key, {
          dateKey: key,
          label: formatShortDate(key),
          fullLabel: formatFullDate(key),
          revenue: 0,
          totalOrders: 0,
          deliveredOrders: 0,
          cancelledOrders: 0,
          activeOrders: 0
        });
      }
    }

    let totalRevenue = 0;
    let totalOrdersCount = 0;
    let validOrdersCount = 0;
    let deliveredCount = 0;
    let cancelledCount = 0;
    let pendingCount = 0;
    let inProgressCount = 0;

    const productStatsMap = new Map<string, ProductStat>();

    filteredOrders.forEach((order) => {
      const status = normalizeStatus(order.status || order.orderStatus, order.type, order.returnStatus);
      const isCancelledOrReturned =
        status === "cancelled" || status === "rejected" || status === "return_approved";
      const isDelivered = status === "delivered";
      const isPending = status === "pending";

      totalOrdersCount += 1;
      if (isDelivered) deliveredCount += 1;
      else if (isCancelledOrReturned) cancelledCount += 1;
      else if (isPending) pendingCount += 1;
      else inProgressCount += 1;

      const orderRevenue = includeCancelled || !isCancelledOrReturned ? Number(order.total || 0) : 0;
      if (includeCancelled || !isCancelledOrReturned) {
        validOrdersCount += 1;
        totalRevenue += orderRevenue;
      }

      const ts = getTimestampMs(order.createdAt);
      if (ts > 0) {
        const key = toLocalDateKey(ts);
        let bucket = bucketMap.get(key);
        if (!bucket && dateRange === "all") {
          bucket = {
            dateKey: key,
            label: formatShortDate(key),
            fullLabel: formatFullDate(key),
            revenue: 0,
            totalOrders: 0,
            deliveredOrders: 0,
            cancelledOrders: 0,
            activeOrders: 0
          };
          bucketMap.set(key, bucket);
        }
        if (bucket) {
          bucket.totalOrders += 1;
          bucket.revenue += orderRevenue;
          if (isDelivered) bucket.deliveredOrders += 1;
          else if (isCancelledOrReturned) bucket.cancelledOrders += 1;
          else bucket.activeOrders += 1;
        }
      }

      if (includeCancelled || !isCancelledOrReturned) {
        const items = Array.isArray(order.items) ? order.items : [];
        const seenInOrder = new Set<string>();
        items.forEach((item) => {
          const rawName = String(item?.name || "").trim();
          if (!rawName) return;
          const key = rawName.toLowerCase();
          const qty = Math.max(0, Number(item?.qty || 1));
          const price = Math.max(0, Number(item?.price || 0));
          const catalogProd = productCatalogMap.get(key);

          const existing = productStatsMap.get(key) || {
            key,
            name: catalogProd?.name || rawName,
            category: catalogProd?.category || "Grocery",
            unitsSold: 0,
            revenue: 0,
            orderCount: 0
          };

          existing.unitsSold += qty;
          existing.revenue += qty * price;
          if (!seenInOrder.has(key)) {
            existing.orderCount += 1;
            seenInOrder.add(key);
          }
          productStatsMap.set(key, existing);
        });
      }
    });

    const dailyBuckets = Array.from(bucketMap.values()).sort((a, b) =>
      a.dateKey.localeCompare(b.dateKey)
    );

    const avgOrderValue = validOrdersCount > 0 ? totalRevenue / validOrdersCount : 0;
    const fulfillmentRate =
      totalOrdersCount > 0 ? Math.round((deliveredCount / totalOrdersCount) * 100) : 0;
    const avgOrdersPerDay =
      dailyBuckets.length > 0 ? totalOrdersCount / dailyBuckets.length : 0;

    const peakDay = dailyBuckets.reduce<DailyBucket | null>(
      (best, cur) => (!best || cur.revenue > best.revenue ? cur : best),
      null
    );

    const allTopProducts = Array.from(productStatsMap.values());
    const q = searchQuery.trim().toLowerCase();
    const searchedProducts = q
      ? allTopProducts.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.category.toLowerCase().includes(q)
        )
      : allTopProducts;

    const sortedTopProducts = [...searchedProducts]
      .sort((a, b) =>
        productRankBy === "revenue"
          ? b.revenue - a.revenue || b.unitsSold - a.unitsSold
          : b.unitsSold - a.unitsSold || b.revenue - a.revenue
      )
      .slice(0, 10);

    return {
      dailyBuckets,
      totalRevenue,
      totalOrdersCount,
      validOrdersCount,
      deliveredCount,
      cancelledCount,
      pendingCount,
      inProgressCount,
      avgOrderValue,
      fulfillmentRate,
      avgOrdersPerDay,
      peakDay,
      topProducts: sortedTopProducts,
      totalUniqueProductsSold: allTopProducts.length
    };
  }, [
    orders,
    dateRange,
    includeCancelled,
    productRankBy,
    searchQuery,
    getTimestampMs,
    normalizeStatus,
    productCatalogMap
  ]);

  const handleExportAnalyticsCSV = () => {
    const rows: string[] = [
      "Section,Label,Metric 1,Metric 2,Metric 3",
      ...analyticsData.dailyBuckets.map(
        (b) =>
          `Daily,"${b.fullLabel}",Revenue: ${Math.round(b.revenue)},Orders: ${b.totalOrders},Delivered: ${b.deliveredOrders}`
      ),
      ...analyticsData.topProducts.map(
        (p, idx) =>
          `Top Product #${idx + 1},"${p.name.replace(/"/g, '""')}",Units Sold: ${p.unitsSold},Revenue: ${Math.round(p.revenue)},Orders: ${p.orderCount}`
      )
    ];

    const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `zypsomart_analytics_${dateRange}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Chart 1 geometry: Daily Revenue Bar Chart
  const revChart = useMemo(() => {
    const buckets = analyticsData.dailyBuckets;
    const width = 720;
    const height = 250;
    const pad = { top: 18, right: 16, bottom: 36, left: 54 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;

    const maxRev = Math.max(100, ...buckets.map((b) => b.revenue));
    const niceMax = Math.ceil(maxRev / 100) * 100;
    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
      value: Math.round(niceMax * t),
      y: pad.top + innerH - t * innerH
    }));

    const slotW = buckets.length > 0 ? innerW / buckets.length : innerW;
    const barW = Math.max(6, Math.min(28, slotW * 0.62));
    const labelStep = buckets.length > 18 ? Math.ceil(buckets.length / 7) : buckets.length > 10 ? 2 : 1;

    const bars = buckets.map((b, i) => {
      const h = (b.revenue / niceMax) * innerH;
      const x = pad.left + i * slotW + (slotW - barW) / 2;
      const y = pad.top + innerH - h;
      const cx = pad.left + i * slotW + slotW / 2;
      return {
        ...b,
        index: i,
        x,
        y,
        w: barW,
        h: Math.max(b.revenue > 0 ? 3 : 0, h),
        cx,
        showLabel: i % labelStep === 0 || i === buckets.length - 1
      };
    });

    return { width, height, pad, innerW, innerH, niceMax, yTicks, bars };
  }, [analyticsData.dailyBuckets]);

  // Chart 2 geometry: Order Volume Trends (Total vs Delivered Area/Line Chart)
  const volChart = useMemo(() => {
    const buckets = analyticsData.dailyBuckets;
    const width = 720;
    const height = 250;
    const pad = { top: 18, right: 18, bottom: 36, left: 42 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;

    const maxOrders = Math.max(4, ...buckets.map((b) => b.totalOrders));
    const niceMax = Math.ceil(maxOrders / 4) * 4;
    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
      value: Math.round(niceMax * t),
      y: pad.top + innerH - t * innerH
    }));

    const labelStep = buckets.length > 18 ? Math.ceil(buckets.length / 7) : buckets.length > 10 ? 2 : 1;
    const points = buckets.map((b, i) => {
      const x =
        buckets.length <= 1
          ? pad.left + innerW / 2
          : pad.left + (i / (buckets.length - 1)) * innerW;
      const yTotal = pad.top + innerH - (b.totalOrders / niceMax) * innerH;
      const yDelivered = pad.top + innerH - (b.deliveredOrders / niceMax) * innerH;
      return {
        ...b,
        index: i,
        x,
        yTotal,
        yDelivered,
        showLabel: i % labelStep === 0 || i === buckets.length - 1
      };
    });

    const totalLine = points.map((p) => `${p.x},${p.yTotal}`).join(" ");
    const deliveredLine = points.map((p) => `${p.x},${p.yDelivered}`).join(" ");
    const totalArea =
      points.length > 0
        ? `M ${points[0].x},${pad.top + innerH} ` +
          points.map((p) => `L ${p.x},${p.yTotal}`).join(" ") +
          ` L ${points[points.length - 1].x},${pad.top + innerH} Z`
        : "";

    return { width, height, pad, innerW, innerH, niceMax, yTicks, points, totalLine, deliveredLine, totalArea };
  }, [analyticsData.dailyBuckets]);

  const activeRevDay =
    hoveredRevIdx !== null && revChart.bars[hoveredRevIdx]
      ? revChart.bars[hoveredRevIdx]
      : analyticsData.peakDay;

  const activeVolDay =
    hoveredVolIdx !== null && volChart.points[hoveredVolIdx]
      ? volChart.points[hoveredVolIdx]
      : volChart.points[volChart.points.length - 1] || null;

  const maxProductMetric = useMemo(() => {
    if (analyticsData.topProducts.length === 0) return 1;
    return Math.max(
      1,
      ...analyticsData.topProducts.map((p) =>
        productRankBy === "revenue" ? p.revenue : p.unitsSold
      )
    );
  }, [analyticsData.topProducts, productRankBy]);

  if (orders.length === 0) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center max-w-xl mx-auto my-8">
        <div className="w-14 h-14 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto mb-4">
          <BarChart3 size={28} />
        </div>
        <h3 className="text-lg font-bold text-slate-900 mb-1">No Order Data for Analytics Yet</h3>
        <p className="text-sm text-slate-500 mb-6">
          Once customer orders are synced, daily revenue, top-selling products, and order volume charts will appear here automatically.
        </p>
        <div className="flex items-center justify-center gap-3 flex-wrap">
          <button
            onClick={onRefresh}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition-colors cursor-pointer"
          >
            <RefreshCcw size={15} />
            <span>Sync Orders</span>
          </button>
          <button
            onClick={onNavigateToOrders}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-colors cursor-pointer"
          >
            <ShoppingCart size={15} />
            <span>Go to Orders</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-24">
      {/* Toolbar: Timeframe Selector & Actions */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-1 bg-slate-100 rounded-xl">
            {(
              [
                { id: "7d", label: "7 Days" },
                { id: "14d", label: "14 Days" },
                { id: "30d", label: "30 Days" },
                { id: "all", label: "All Loaded" }
              ] as { id: DateRangeOption; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setDateRange(opt.id);
                  setHoveredRevIdx(null);
                  setHoveredVolIdx(null);
                }}
                className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  dateRange === opt.id
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setIncludeCancelled((prev) => !prev)}
            className={`px-3 py-2 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              includeCancelled
                ? "bg-amber-50 border-amber-200 text-amber-800"
                : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
            }`}
          >
            {includeCancelled ? "Including Cancelled Orders" : "Excluding Cancelled Orders"}
          </button>
        </div>

        <div className="flex items-center justify-between lg:justify-end gap-3 text-xs text-slate-500">
          <span className="tabular-nums">
            Showing {analyticsData.totalOrdersCount} orders · {analyticsData.dailyBuckets.length} days
          </span>
          <button
            type="button"
            onClick={handleExportAnalyticsCSV}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download size={14} />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500">Total Revenue</span>
            <IndianRupee size={16} className="text-emerald-600" />
          </div>
          <p className="text-xl sm:text-2xl font-black text-slate-900 tabular-nums tracking-tight">
            {formatINR(analyticsData.totalRevenue)}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {analyticsData.validOrdersCount} revenue-counting orders
          </p>
        </div>

        <div className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500">Order Volume</span>
            <ShoppingBag size={16} className="text-slate-700" />
          </div>
          <p className="text-xl sm:text-2xl font-black text-slate-900 tabular-nums tracking-tight">
            {analyticsData.totalOrdersCount}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {analyticsData.avgOrdersPerDay.toFixed(1)} orders / day avg
          </p>
        </div>

        <div className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500">Avg. Order Value</span>
            <TrendingUp size={16} className="text-emerald-600" />
          </div>
          <p className="text-xl sm:text-2xl font-black text-slate-900 tabular-nums tracking-tight">
            {formatINR(analyticsData.avgOrderValue)}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {analyticsData.peakDay
              ? `Peak day: ${analyticsData.peakDay.label} (${formatINR(analyticsData.peakDay.revenue)})`
              : "Per valid order"}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500">Fulfillment Rate</span>
            <Package size={16} className="text-amber-600" />
          </div>
          <p className="text-xl sm:text-2xl font-black text-slate-900 tabular-nums tracking-tight">
            {analyticsData.fulfillmentRate}%
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {analyticsData.deliveredCount} delivered · {analyticsData.cancelledCount} cancelled
          </p>
        </div>
      </div>

      {/* Charts Grid: Daily Revenue + Order Volume Trends */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 sm:gap-6">
        {/* Daily Revenue Bar Chart */}
        <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">Daily Revenue</h3>
              <p className="text-xs text-slate-500">
                Revenue per day in Indian Rupees (INR)
              </p>
            </div>
            {activeRevDay && (
              <div className="text-left sm:text-right">
                <p className="text-sm font-extrabold text-emerald-700 tabular-nums">
                  {formatINR(activeRevDay.revenue)}
                </p>
                <p className="text-[11px] text-slate-500 tabular-nums">
                  {activeRevDay.fullLabel} · {activeRevDay.totalOrders} orders
                </p>
              </div>
            )}
          </div>

          <div className="w-full overflow-x-auto">
            <svg
              viewBox={`0 0 ${revChart.width} ${revChart.height}`}
              className="w-full min-w-[460px] h-auto select-none"
              role="img"
              aria-label="Daily revenue bar chart"
            >
              {revChart.yTicks.map((tick, idx) => (
                <g key={idx}>
                  <line
                    x1={revChart.pad.left}
                    y1={tick.y}
                    x2={revChart.width - revChart.pad.right}
                    y2={tick.y}
                    stroke="#e2e8f0"
                    strokeDasharray={idx === 0 ? undefined : "3 3"}
                    strokeWidth={1}
                  />
                  <text
                    x={revChart.pad.left - 8}
                    y={tick.y + 4}
                    textAnchor="end"
                    className="fill-slate-400 text-[11px] font-mono tabular-nums"
                  >
                    {formatCompactINR(tick.value)}
                  </text>
                </g>
              ))}

              {revChart.bars.map((bar) => {
                const isHovered = hoveredRevIdx === bar.index;
                const isPeak =
                  hoveredRevIdx === null &&
                  analyticsData.peakDay?.dateKey === bar.dateKey &&
                  bar.revenue > 0;
                return (
                  <g
                    key={bar.dateKey}
                    onMouseEnter={() => setHoveredRevIdx(bar.index)}
                    onMouseLeave={() => setHoveredRevIdx(null)}
                    onClick={() => setHoveredRevIdx(bar.index)}
                    className="cursor-pointer"
                  >
                    <rect
                      x={bar.x - 4}
                      y={revChart.pad.top}
                      width={bar.w + 8}
                      height={revChart.innerH}
                      fill="transparent"
                    />
                    <rect
                      x={bar.x}
                      y={bar.y}
                      width={bar.w}
                      height={bar.h}
                      rx={4}
                      fill={isHovered || isPeak ? "#059669" : "#34d399"}
                      opacity={hoveredRevIdx !== null && !isHovered ? 0.55 : 1}
                    />
                    {bar.showLabel && (
                      <text
                        x={bar.cx}
                        y={revChart.height - 12}
                        textAnchor="middle"
                        className="fill-slate-500 text-[10px] font-medium"
                      >
                        {bar.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
        </section>

        {/* Order Volume Trends Chart */}
        <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">Order Volume Trends</h3>
              <div className="flex items-center gap-4 text-xs text-slate-500 mt-0.5">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-0.5 bg-slate-900 inline-block" />
                  Total Orders
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-0.5 bg-emerald-600 inline-block" />
                  Delivered
                </span>
              </div>
            </div>
            {activeVolDay && (
              <div className="text-left sm:text-right">
                <p className="text-sm font-extrabold text-slate-900 tabular-nums">
                  {activeVolDay.totalOrders} total · {activeVolDay.deliveredOrders} delivered
                </p>
                <p className="text-[11px] text-slate-500 tabular-nums">
                  {activeVolDay.fullLabel}
                </p>
              </div>
            )}
          </div>

          <div className="w-full overflow-x-auto">
            <svg
              viewBox={`0 0 ${volChart.width} ${volChart.height}`}
              className="w-full min-w-[460px] h-auto select-none"
              role="img"
              aria-label="Order volume trend line chart"
            >
              <defs>
                <linearGradient id="orderVolumeAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#0f172a" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#0f172a" stopOpacity="0.01" />
                </linearGradient>
              </defs>

              {volChart.yTicks.map((tick, idx) => (
                <g key={idx}>
                  <line
                    x1={volChart.pad.left}
                    y1={tick.y}
                    x2={volChart.width - volChart.pad.right}
                    y2={tick.y}
                    stroke="#e2e8f0"
                    strokeDasharray={idx === 0 ? undefined : "3 3"}
                    strokeWidth={1}
                  />
                  <text
                    x={volChart.pad.left - 8}
                    y={tick.y + 4}
                    textAnchor="end"
                    className="fill-slate-400 text-[11px] font-mono tabular-nums"
                  >
                    {tick.value}
                  </text>
                </g>
              ))}

              {volChart.totalArea && (
                <path d={volChart.totalArea} fill="url(#orderVolumeAreaGrad)" />
              )}

              {volChart.points.length > 1 && (
                <>
                  <polyline
                    fill="none"
                    stroke="#0f172a"
                    strokeWidth={2.5}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={volChart.totalLine}
                  />
                  <polyline
                    fill="none"
                    stroke="#059669"
                    strokeWidth={2.25}
                    strokeDasharray="5 4"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={volChart.deliveredLine}
                  />
                </>
              )}

              {volChart.points.map((pt) => {
                const isHovered = hoveredVolIdx === pt.index;
                return (
                  <g
                    key={pt.dateKey}
                    onMouseEnter={() => setHoveredVolIdx(pt.index)}
                    onMouseLeave={() => setHoveredVolIdx(null)}
                    onClick={() => setHoveredVolIdx(pt.index)}
                    className="cursor-pointer"
                  >
                    <rect
                      x={pt.x - 10}
                      y={volChart.pad.top}
                      width={20}
                      height={volChart.innerH}
                      fill="transparent"
                    />
                    {isHovered && (
                      <line
                        x1={pt.x}
                        y1={volChart.pad.top}
                        x2={pt.x}
                        y2={volChart.pad.top + volChart.innerH}
                        stroke="#94a3b8"
                        strokeWidth={1}
                        strokeDasharray="3 3"
                      />
                    )}
                    <circle
                      cx={pt.x}
                      cy={pt.yTotal}
                      r={isHovered ? 5 : 3}
                      fill="#0f172a"
                      stroke="#ffffff"
                      strokeWidth={1.5}
                    />
                    <circle
                      cx={pt.x}
                      cy={pt.yDelivered}
                      r={isHovered ? 4.5 : 2.5}
                      fill="#059669"
                      stroke="#ffffff"
                      strokeWidth={1.5}
                    />
                    {pt.showLabel && (
                      <text
                        x={pt.x}
                        y={volChart.height - 12}
                        textAnchor="middle"
                        className="fill-slate-500 text-[10px] font-medium"
                      >
                        {pt.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Status Composition Strip */}
          <div className="mt-4 pt-4 border-t border-slate-100 space-y-2">
            <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden flex">
              {analyticsData.totalOrdersCount > 0 && (
                <>
                  <div
                    style={{
                      width: `${(analyticsData.deliveredCount / analyticsData.totalOrdersCount) * 100}%`
                    }}
                    className="bg-emerald-600 h-full"
                    title={`Delivered: ${analyticsData.deliveredCount}`}
                  />
                  <div
                    style={{
                      width: `${(analyticsData.inProgressCount / analyticsData.totalOrdersCount) * 100}%`
                    }}
                    className="bg-amber-500 h-full"
                    title={`In Progress: ${analyticsData.inProgressCount}`}
                  />
                  <div
                    style={{
                      width: `${(analyticsData.pendingCount / analyticsData.totalOrdersCount) * 100}%`
                    }}
                    className="bg-slate-400 h-full"
                    title={`Pending: ${analyticsData.pendingCount}`}
                  />
                  <div
                    style={{
                      width: `${(analyticsData.cancelledCount / analyticsData.totalOrdersCount) * 100}%`
                    }}
                    className="bg-red-500 h-full"
                    title={`Cancelled / Returned: ${analyticsData.cancelledCount}`}
                  />
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 tabular-nums">
              <span>Delivered: {analyticsData.deliveredCount}</span>
              <span>In Progress: {analyticsData.inProgressCount}</span>
              <span>Pending: {analyticsData.pendingCount}</span>
              <span>Cancelled / Returned: {analyticsData.cancelledCount}</span>
            </div>
          </div>
        </section>
      </div>

      {/* Top-Selling Products Section (Horizontal Bar Chart + Table) */}
      <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
          <div>
            <h3 className="text-base font-bold text-slate-900">Top-Selling Products</h3>
            <p className="text-xs text-slate-500 tabular-nums">
              Top {analyticsData.topProducts.length} of {analyticsData.totalUniqueProductsSold} items ordered in this period
            </p>
          </div>
          <div className="inline-flex items-center p-1 bg-slate-100 rounded-xl self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setProductRankBy("revenue")}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                productRankBy === "revenue"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              By Revenue
            </button>
            <button
              type="button"
              onClick={() => setProductRankBy("units")}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                productRankBy === "units"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              By Units Sold
            </button>
          </div>
        </div>

        {analyticsData.topProducts.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            No matching product sales found for this timeframe.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Horizontal Bar Chart */}
            <div className="lg:col-span-6 space-y-3">
              {analyticsData.topProducts.map((prod, idx) => {
                const metricValue = productRankBy === "revenue" ? prod.revenue : prod.unitsSold;
                const pct = Math.max(4, Math.round((metricValue / maxProductMetric) * 100));
                return (
                  <div key={prod.key} className="space-y-1">
                    <div className="flex items-center justify-between text-xs gap-3">
                      <span className="font-semibold text-slate-800 truncate">
                        <span className="text-slate-400 font-mono mr-1.5 tabular-nums">
                          {String(idx + 1).padStart(2, "0")}.
                        </span>
                        {prod.name}
                      </span>
                      <span className="font-bold text-slate-900 tabular-nums shrink-0">
                        {productRankBy === "revenue"
                          ? formatINR(prod.revenue)
                          : `${prod.unitsSold} units`}
                      </span>
                    </div>
                    <div className="h-2.5 w-full bg-slate-100 rounded-full overflow-hidden">
                      <div
                        style={{ width: `${pct}%` }}
                        className={`h-full rounded-full transition-all duration-300 ${
                          idx === 0
                            ? "bg-emerald-600"
                            : idx < 3
                            ? "bg-emerald-500"
                            : "bg-slate-400"
                        }`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Structured Data Table */}
            <div className="lg:col-span-6 overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                    <th className="py-2.5 px-3">Product</th>
                    <th className="py-2.5 px-3 text-right">Units</th>
                    <th className="py-2.5 px-3 text-right">Orders</th>
                    <th className="py-2.5 px-3 text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {analyticsData.topProducts.map((prod) => (
                    <tr key={prod.key} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2.5 px-3">
                        <p className="font-semibold text-slate-900 truncate max-w-[180px]">
                          {prod.name}
                        </p>
                        <p className="text-[11px] text-slate-400 truncate max-w-[180px]">
                          {prod.category}
                        </p>
                      </td>
                      <td className="py-2.5 px-3 text-right font-semibold text-slate-700 tabular-nums">
                        {prod.unitsSold}
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-500 tabular-nums">
                        {prod.orderCount}
                      </td>
                      <td className="py-2.5 px-3 text-right font-bold text-emerald-700 tabular-nums">
                        {formatINR(prod.revenue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
