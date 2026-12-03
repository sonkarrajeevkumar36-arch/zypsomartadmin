import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  History,
  Image as ImageIcon,
  Link2,
  Package,
  RefreshCcw,
  RotateCcw,
  Search,
  Send,
  Smartphone,
  UserCheck,
  Users,
  X,
  XCircle
} from "lucide-react";
import { collection, getDocs } from "firebase/firestore";
import { db } from "../firebase";
import { adminFetch } from "../utils/adminApi";
import {
  DEFAULT_USER_APP_PRODUCT_ROUTE,
  DEFAULT_USER_APP_URL,
  buildProductDetailUrl,
  normalizeAndValidateClickUrl,
  validatePushMediaUrl
} from "../../shared/pushValidation";

interface CustomerSummary {
  uid: string;
  name: string;
  mobile: string;
  email: string;
  village: string;
  tokenCount: number;
  hasToken: boolean;
  lastLoginAt?: string;
}

interface PushProductItem {
  id: string;
  slug?: string;
  name: string;
  category: string;
  price: number;
  offerPrice?: number;
  offerEnabled?: boolean;
  unit?: string;
  imageUrl?: string;
  isAvailable: boolean;
}

interface PushCampaign {
  id: string;
  title: string;
  message: string;
  imageUrl?: string;
  clickUrl?: string;
  productId?: string;
  productSlug?: string;
  productName?: string;
  targetType: "all" | "selected";
  targetCustomerIds: string[];
  targetCustomerCount: number;
  totalTokensTargeted: number;
  successCount: number;
  failureCount: number;
  invalidTokensRemoved: number;
  status: "sent" | "partial" | "failed";
  failureReasons?: Record<string, number>;
  failureDetails?: string[];
  sentBy: string;
  sentAt: string;
}

interface PushNotificationsViewProps {
  searchQuery: string;
  showNotification: (type: "success" | "error", text: string) => void;
}

const FALLBACK_USER_APP_URL =
  String(import.meta.env.VITE_USER_APP_URL || DEFAULT_USER_APP_URL).trim() || DEFAULT_USER_APP_URL;
const FALLBACK_PRODUCT_ROUTE =
  String(import.meta.env.VITE_USER_APP_PRODUCT_ROUTE || DEFAULT_USER_APP_PRODUCT_ROUTE).trim() ||
  DEFAULT_USER_APP_PRODUCT_ROUTE;

export const PushNotificationsView: React.FC<PushNotificationsViewProps> = ({
  searchQuery,
  showNotification
}) => {
  const [customers, setCustomers] = useState<CustomerSummary[]>([]);
  const [summary, setSummary] = useState({
    totalCustomers: 0,
    reachableCustomers: 0,
    totalTokens: 0
  });
  const [products, setProducts] = useState<PushProductItem[]>([]);
  const [loadingProducts, setLoadingProducts] = useState<boolean>(true);
  const [userAppUrl, setUserAppUrl] = useState<string>(FALLBACK_USER_APP_URL);
  const [productRouteTemplate, setProductRouteTemplate] = useState<string>(FALLBACK_PRODUCT_ROUTE);

  const [history, setHistory] = useState<PushCampaign[]>([]);
  const [totals, setTotals] = useState({
    campaigns: 0,
    delivered: 0,
    failed: 0,
    cleanedTokens: 0
  });
  const [fcmConfigured, setFcmConfigured] = useState<boolean>(true);
  const [loadingData, setLoadingData] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string>("");
  const [backendWarnings, setBackendWarnings] = useState<string[]>([]);

  // Composer form state
  const [targetType, setTargetType] = useState<"all" | "selected">("all");
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<Set<string>>(new Set());
  const [customerSearch, setCustomerSearch] = useState("");
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [clickUrl, setClickUrl] = useState("");
  const [imagePreviewStatus, setImagePreviewStatus] = useState<"idle" | "loading" | "loaded" | "error">("idle");
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);

  // Link Notification to Product state
  const [selectedProductId, setSelectedProductId] = useState<string>("");
  const [isProductDropdownOpen, setIsProductDropdownOpen] = useState<boolean>(false);
  const [productSearch, setProductSearch] = useState<string>("");
  const [autoFilledProductUrl, setAutoFilledProductUrl] = useState<string>("");
  const [autoFilledProductImage, setAutoFilledProductImage] = useState<string>("");
  const productDropdownRef = useRef<HTMLDivElement | null>(null);

  // Send status & latest report
  const [isSending, setIsSending] = useState(false);
  const [sendResult, setSendResult] = useState<{
    type: "success" | "partial" | "error";
    text: string;
    campaign?: PushCampaign;
  } | null>(null);

  const imageValidation = useMemo(() => validatePushMediaUrl(imageUrl), [imageUrl]);
  const clickValidation = useMemo(() => normalizeAndValidateClickUrl(clickUrl), [clickUrl]);

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedProductId) || null,
    [products, selectedProductId]
  );

  const generatedSelectedProductUrl = useMemo(() => {
    if (!selectedProduct) return "";
    return buildProductDetailUrl({
      productId: selectedProduct.id,
      productSlug: selectedProduct.slug,
      baseUrl: userAppUrl,
      routeTemplate: productRouteTemplate
    });
  }, [selectedProduct, userAppUrl, productRouteTemplate]);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (
        productDropdownRef.current &&
        !productDropdownRef.current.contains(e.target as Node)
      ) {
        setIsProductDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  const loadPushData = async () => {
    setLoadingData(true);
    setLoadingProducts(true);
    setLoadError("");
    setBackendWarnings([]);
    try {
      const [custRes, histRes, prodRes] = await Promise.all([
        adminFetch("/api/admin/push/customers"),
        adminFetch("/api/admin/push/history"),
        adminFetch("/api/admin/push/products")
      ]);

      const errors: string[] = [];

      const custJson = await custRes.json().catch(() => null);
      if (custRes.ok && custJson?.success) {
        const list: CustomerSummary[] = Array.isArray(custJson.customers) ? custJson.customers : [];
        setCustomers(list);
        if (custJson.summary) {
          setSummary({
            totalCustomers: Number(custJson.summary.totalCustomers ?? list.length),
            reachableCustomers: Number(
              custJson.summary.reachableCustomers ?? list.filter((c) => c.hasToken).length
            ),
            totalTokens: Number(
              custJson.summary.totalTokens ?? list.reduce((acc, c) => acc + c.tokenCount, 0)
            )
          });
        } else {
          setSummary({
            totalCustomers: list.length,
            reachableCustomers: list.filter((c) => c.hasToken).length,
            totalTokens: list.reduce((acc, c) => acc + c.tokenCount, 0)
          });
        }
        setFcmConfigured(Boolean(custJson.fcmConfigured));
        if (Array.isArray(custJson.warnings) && custJson.warnings.length > 0) {
          setBackendWarnings(custJson.warnings);
        }
      } else {
        const errMsg =
          custJson?.error || `Failed to load registered customers (HTTP ${custRes.status}).`;
        errors.push(errMsg);
        if (typeof custJson?.fcmConfigured === "boolean") {
          setFcmConfigured(custJson.fcmConfigured);
        }
      }

      const histJson = await histRes.json().catch(() => null);
      if (histRes.ok && histJson?.success) {
        setHistory(Array.isArray(histJson.history) ? histJson.history : []);
        if (histJson.totals) {
          setTotals(histJson.totals);
        }
        if (typeof histJson.fcmConfigured === "boolean") {
          setFcmConfigured(histJson.fcmConfigured);
        }
      } else if (!histRes.ok) {
        errors.push(histJson?.error || `Failed to load history (HTTP ${histRes.status}).`);
      }

      // Load Firestore products (prefer backend endpoint, fallback to direct Firestore SDK read)
      let loadedProducts: PushProductItem[] = [];
      const prodJson = await prodRes.json().catch(() => null);
      if (prodRes.ok && prodJson?.success && Array.isArray(prodJson.products)) {
        loadedProducts = prodJson.products;
        if (typeof prodJson.userAppUrl === "string" && prodJson.userAppUrl.trim()) {
          setUserAppUrl(prodJson.userAppUrl.trim());
        }
        if (typeof prodJson.productRouteTemplate === "string" && prodJson.productRouteTemplate.trim()) {
          setProductRouteTemplate(prodJson.productRouteTemplate.trim());
        }
      } else {
        try {
          const snap = await getDocs(collection(db, "products"));
          loadedProducts = snap.docs
            .map((d) => {
              const data = d.data() || {};
              const name = String(data.name || "").trim();
              if (!name) return null;
              const rawSlug =
                typeof data.slug === "string" && data.slug.trim()
                  ? data.slug.trim()
                  : typeof data.productSlug === "string" && data.productSlug.trim()
                  ? data.productSlug.trim()
                  : undefined;
              const rawImage = String(data.imageUrl || data.image || "").trim();
              const validImg = validatePushMediaUrl(rawImage);
              const priceNum = Number(data.price);
              const offerPriceNum = Number(data.offerPrice);
              const hasOffer =
                Boolean(data.isOffer) &&
                data.offerEnabled !== false &&
                Number.isFinite(offerPriceNum) &&
                offerPriceNum > 0;
              return {
                id: d.id,
                ...(rawSlug ? { slug: rawSlug } : {}),
                name,
                category: String(data.category || "").trim(),
                price: Number.isFinite(priceNum) ? priceNum : 0,
                ...(hasOffer ? { offerPrice: offerPriceNum, offerEnabled: true } : {}),
                ...(typeof data.unit === "string" && data.unit.trim() ? { unit: data.unit.trim() } : {}),
                ...(validImg.valid && validImg.value ? { imageUrl: validImg.value } : {}),
                isAvailable: data.isAvailable !== false
              } as PushProductItem;
            })
            .filter((p): p is PushProductItem => p !== null)
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
        } catch (firestoreProdErr) {
          console.warn("[PushNotifications] Product directory fallback notice:", firestoreProdErr);
        }
      }
      setProducts(loadedProducts);

      if (errors.length > 0) {
        setLoadError(errors.join(" "));
      }
    } catch (err: any) {
      setLoadError(err?.message || "Network error while loading push notification data.");
    } finally {
      setLoadingData(false);
      setLoadingProducts(false);
    }
  };

  useEffect(() => {
    loadPushData();
  }, []);

  const reachableCustomers = useMemo(
    () => customers.filter((c) => c.hasToken),
    [customers]
  );

  const filteredCustomers = useMemo(() => {
    const q = (customerSearch || searchQuery || "").trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.mobile.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        c.village.toLowerCase().includes(q)
    );
  }, [customers, customerSearch, searchQuery]);

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        (p.slug || "").toLowerCase().includes(q)
    );
  }, [products, productSearch]);

  const filteredHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return history;
    return history.filter(
      (h) =>
        h.title.toLowerCase().includes(q) ||
        h.message.toLowerCase().includes(q) ||
        (h.productName || "").toLowerCase().includes(q) ||
        (h.productId || "").toLowerCase().includes(q) ||
        (h.sentBy || "").toLowerCase().includes(q)
    );
  }, [history, searchQuery]);

  const handleSelectProduct = (product: PushProductItem) => {
    setSelectedProductId(product.id);
    setIsProductDropdownOpen(false);
    setProductSearch("");

    const productUrl = buildProductDetailUrl({
      productId: product.id,
      productSlug: product.slug,
      baseUrl: userAppUrl,
      routeTemplate: productRouteTemplate
    });

    if (productUrl) {
      setClickUrl(productUrl);
      setAutoFilledProductUrl(productUrl);
    }

    // Conveniently use product's real image if Image URL is empty or was auto-filled by a previous product
    const shouldReplaceImage =
      !imageUrl.trim() || (autoFilledProductImage && imageUrl.trim() === autoFilledProductImage);
    if (shouldReplaceImage && product.imageUrl && validatePushMediaUrl(product.imageUrl).valid) {
      setImageUrl(product.imageUrl);
      setAutoFilledProductImage(product.imageUrl);
      setImagePreviewStatus("loading");
    } else if (shouldReplaceImage && !product.imageUrl) {
      setImageUrl("");
      setAutoFilledProductImage("");
      setImagePreviewStatus("idle");
    }
  };

  const handleClearSelectedProduct = () => {
    setSelectedProductId("");
    setIsProductDropdownOpen(false);
    if (autoFilledProductUrl && clickUrl.trim() === autoFilledProductUrl) {
      setClickUrl("");
    }
    setAutoFilledProductUrl("");
    if (autoFilledProductImage && imageUrl.trim() === autoFilledProductImage) {
      setImageUrl("");
      setImagePreviewStatus("idle");
    }
    setAutoFilledProductImage("");
  };

  const handleResetToProductUrl = () => {
    if (!generatedSelectedProductUrl) return;
    setClickUrl(generatedSelectedProductUrl);
    setAutoFilledProductUrl(generatedSelectedProductUrl);
  };

  const toggleCustomerSelection = (uid: string) => {
    setSelectedCustomerIds((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const selectAllReachable = () => {
    setSelectedCustomerIds(new Set(reachableCustomers.map((c) => c.uid)));
  };

  const clearCustomerSelection = () => {
    setSelectedCustomerIds(new Set());
  };

  const handleReuseCampaign = (campaign: PushCampaign) => {
    setTitle(campaign.title || "");
    setMessage(campaign.message || "");
    const nextImg = campaign.imageUrl || "";
    setImageUrl(nextImg);
    setImagePreviewStatus(nextImg && validatePushMediaUrl(nextImg).valid ? "loading" : "idle");
    setClickUrl(campaign.clickUrl || "");
    setSelectedProductId(campaign.productId || "");
    setAutoFilledProductUrl(campaign.productId && campaign.clickUrl ? campaign.clickUrl : "");
    setAutoFilledProductImage("");
    setHasAttemptedSubmit(false);
    if (campaign.targetType === "selected" && Array.isArray(campaign.targetCustomerIds)) {
      setTargetType("selected");
      setSelectedCustomerIds(new Set(campaign.targetCustomerIds));
    } else {
      setTargetType("all");
    }
    showNotification("success", "Loaded campaign details into notification composer.");
  };

  const handleClickUrlBlur = () => {
    if (clickUrl.trim() && clickValidation.valid && clickValidation.normalized) {
      setClickUrl(clickValidation.value);
    }
  };

  const handleSendNotification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSending) return;
    setHasAttemptedSubmit(true);

    const cleanTitle = title.trim();
    const cleanMessage = message.trim();
    const imgCheck = validatePushMediaUrl(imageUrl);
    const effectiveClickRaw = clickUrl.trim() || generatedSelectedProductUrl;
    const clkCheck = normalizeAndValidateClickUrl(effectiveClickRaw);

    if (!cleanTitle) {
      showNotification("error", "Please enter a notification title.");
      return;
    }
    if (!cleanMessage) {
      showNotification("error", "Please enter a notification message.");
      return;
    }
    if (!imgCheck.valid) {
      showNotification("error", imgCheck.error || "Please enter a valid optional Image URL.");
      return;
    }
    if (!clkCheck.valid) {
      showNotification("error", clkCheck.error || "Please enter a valid optional Click URL.");
      return;
    }
    if (clkCheck.normalized && clkCheck.value) {
      setClickUrl(clkCheck.value);
    }
    if (targetType === "selected" && selectedCustomerIds.size === 0) {
      showNotification("error", "Select at least one customer to notify.");
      return;
    }

    setIsSending(true);
    setSendResult(null);

    try {
      const res = await adminFetch("/api/admin/push/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: cleanTitle,
          message: cleanMessage,
          imageUrl: imgCheck.value || undefined,
          clickUrl: clkCheck.value || undefined,
          productId: selectedProduct?.id || undefined,
          targetType,
          customerIds: targetType === "selected" ? Array.from(selectedCustomerIds) : undefined
        })
      });

      const data = await res.json().catch(() => ({}));
      const campaign: PushCampaign | undefined = data.campaign;

      if (res.ok && data.success) {
        const isPartial = Boolean(data.partial || (campaign && campaign.failureCount > 0));
        setSendResult({
          type: isPartial ? "partial" : "success",
          text: data.message || "Push notification dispatched.",
          campaign
        });
        showNotification("success", data.message || "Push notification sent!");
        setTitle("");
        setMessage("");
        setImageUrl("");
        setClickUrl("");
        setSelectedProductId("");
        setAutoFilledProductUrl("");
        setAutoFilledProductImage("");
        setProductSearch("");
        setIsProductDropdownOpen(false);
        setImagePreviewStatus("idle");
        setHasAttemptedSubmit(false);
        await loadPushData();
      } else {
        const errMsg = data.error || `Failed to send notification (HTTP ${res.status}).`;
        setSendResult({
          type: "error",
          text: errMsg,
          campaign
        });
        showNotification("error", errMsg);
        if (campaign) {
          await loadPushData();
        }
      }
    } catch (err: any) {
      const msg = err?.message || "Network error while sending push notification.";
      setSendResult({ type: "error", text: msg });
      showNotification("error", msg);
    } finally {
      setIsSending(false);
    }
  };

  const selectedReachableCount = useMemo(() => {
    let count = 0;
    for (const uid of selectedCustomerIds) {
      if (customers.some((c) => c.uid === uid && c.hasToken)) count += 1;
    }
    return count;
  }, [selectedCustomerIds, customers]);

  const formatTimestamp = (iso: string) => {
    const parsed = Date.parse(iso);
    if (isNaN(parsed)) return iso || "Unknown";
    return new Date(parsed).toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true
    });
  };

  const showImageUrlError = Boolean(imageUrl.trim()) && !imageValidation.valid;
  const showClickUrlError = Boolean(clickUrl.trim()) && !clickValidation.valid;
  const canRenderImagePreview = Boolean(imageUrl.trim()) && imageValidation.valid;
  const isManualClickOverride =
    Boolean(selectedProduct) &&
    Boolean(generatedSelectedProductUrl) &&
    Boolean(clickUrl.trim()) &&
    clickUrl.trim() !== generatedSelectedProductUrl;

  return (
    <div className="space-y-5">
      {/* Backend Firebase Admin SDK Status Alert */}
      {!fcmConfigured && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3">
          <AlertTriangle className="text-amber-600 shrink-0 mt-0.5" size={20} />
          <div className="text-xs sm:text-sm text-amber-900 space-y-1">
            <p className="font-bold">
              Backend Firebase Admin SDK Credentials Required
            </p>
            <p className="text-amber-800 leading-relaxed">
              Set <code className="px-1.5 py-0.5 rounded bg-amber-100 font-mono text-xs">FIREBASE_SERVICE_ACCOUNT_JSON</code> in your Vercel backend environment variables so the server can read all registered customers and send FCM HTTP v1 push notifications.
            </p>
          </div>
        </div>
      )}

      {/* Backend Load Error Banner (Never silently show 0 when API fails) */}
      {loadError && (
        <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <XCircle className="text-rose-600 shrink-0 mt-0.5" size={20} />
            <div className="text-xs sm:text-sm text-rose-900 space-y-1">
              <p className="font-bold">Unable to Load Customer Push Directory</p>
              <p className="text-rose-700 leading-relaxed">{loadError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={loadPushData}
            className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Optional Non-Fatal Backend Diagnostics */}
      {backendWarnings.length > 0 && !loadError && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 text-xs text-amber-900">
          <p className="font-bold mb-1">Directory Sync Notice</p>
          <ul className="list-disc pl-4 space-y-0.5 text-amber-800">
            {backendWarnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
              Customers
            </span>
            <Users size={17} className="text-emerald-600" />
          </div>
          <p className="text-2xl font-black text-slate-900">{summary.totalCustomers}</p>
          <p className="text-xs text-slate-500 mt-0.5">
            {summary.reachableCustomers} push-ready • {summary.totalTokens} device{summary.totalTokens === 1 ? "" : "s"}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
              Campaigns
            </span>
            <Bell size={17} className="text-indigo-600" />
          </div>
          <p className="text-2xl font-black text-slate-900">{totals.campaigns}</p>
          <p className="text-xs text-slate-500 mt-0.5">Total broadcasts logged</p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
              Delivered
            </span>
            <CheckCircle2 size={17} className="text-emerald-600" />
          </div>
          <p className="text-2xl font-black text-emerald-700">{totals.delivered}</p>
          <p className="text-xs text-slate-500 mt-0.5">Successful deliveries</p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
              Failed / Cleaned
            </span>
            <XCircle size={17} className="text-rose-500" />
          </div>
          <p className="text-2xl font-black text-slate-900">
            {totals.failed}
            <span className="text-xs font-semibold text-slate-400 ml-1.5">
              ({totals.cleanedTokens} pruned)
            </span>
          </p>
          <p className="text-xs text-slate-500 mt-0.5">Invalid tokens auto-removed</p>
        </div>
      </div>

      {/* Main Two-Column Grid: Composer + History */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Notification Composer */}
        <section className="lg:col-span-6 bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-visible">
          <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center border border-emerald-100">
                <Send size={18} />
              </div>
              <div>
                <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                  Compose Customer Notification
                </h3>
                <p className="text-xs text-slate-500">
                  Dispatched via FCM HTTP v1 through Firebase Admin SDK
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={loadPushData}
              disabled={loadingData}
              className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 transition-colors cursor-pointer disabled:opacity-50"
              title="Refresh Customers, Products & History"
            >
              <RefreshCcw size={15} className={loadingData ? "animate-spin text-emerald-600" : ""} />
            </button>
          </div>

          <form onSubmit={handleSendNotification} noValidate className="p-5 space-y-4">
            {/* Audience Toggle */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                Target Audience
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setTargetType("all")}
                  className={`flex flex-col items-center justify-center px-3 py-2.5 rounded-xl border text-xs sm:text-sm font-bold transition-all cursor-pointer ${
                    targetType === "all"
                      ? "bg-emerald-600 text-white border-emerald-600 shadow-sm"
                      : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <Users size={15} />
                    <span>All Customers ({summary.totalCustomers})</span>
                  </span>
                  <span
                    className={`text-[10px] font-semibold mt-0.5 ${
                      targetType === "all" ? "text-emerald-100" : "text-slate-500"
                    }`}
                  >
                    {summary.reachableCustomers} push-ready • {summary.totalTokens} device{summary.totalTokens === 1 ? "" : "s"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setTargetType("selected")}
                  className={`flex flex-col items-center justify-center px-3 py-2.5 rounded-xl border text-xs sm:text-sm font-bold transition-all cursor-pointer ${
                    targetType === "selected"
                      ? "bg-emerald-600 text-white border-emerald-600 shadow-sm"
                      : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <UserCheck size={15} />
                    <span>Selected ({selectedCustomerIds.size})</span>
                  </span>
                  <span
                    className={`text-[10px] font-semibold mt-0.5 ${
                      targetType === "selected" ? "text-emerald-100" : "text-slate-500"
                    }`}
                  >
                    {selectedReachableCount} with active FCM token
                  </span>
                </button>
              </div>
            </div>

            {/* Helpful note when customers exist in Auth/Firestore but haven't enabled web/app push yet */}
            {targetType === "all" && !loadingData && summary.totalCustomers > 0 && summary.reachableCustomers === 0 && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2.5 text-xs text-amber-900">
                Found <strong>{summary.totalCustomers}</strong> registered customer(s), but none have saved an active FCM device token yet. Customers appear as push-ready once they allow notifications on the Customer App.
              </div>
            )}

            {/* Selective Customer Picker */}
            {targetType === "selected" && (
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="relative flex-1 min-w-[180px]">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={customerSearch}
                      onChange={(e) => setCustomerSearch(e.target.value)}
                      placeholder="Filter customers by name, mobile, village..."
                      className="w-full pl-8 pr-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={selectAllReachable}
                      className="px-2.5 py-1 bg-white hover:bg-emerald-50 text-emerald-700 border border-slate-200 rounded-lg text-[11px] font-bold cursor-pointer"
                    >
                      Select Push-Ready
                    </button>
                    {selectedCustomerIds.size > 0 && (
                      <button
                        type="button"
                        onClick={clearCustomerSelection}
                        className="px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 rounded-lg text-[11px] font-bold cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                <div className="max-h-48 overflow-y-auto divide-y divide-slate-200/70 bg-white rounded-lg border border-slate-200">
                  {loadingData ? (
                    <div className="p-4 text-center text-xs text-slate-500">
                      Loading registered customers...
                    </div>
                  ) : filteredCustomers.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-500">
                      No matching registered customers found.
                    </div>
                  ) : (
                    filteredCustomers.map((cust) => {
                      const checked = selectedCustomerIds.has(cust.uid);
                      return (
                        <label
                          key={cust.uid}
                          className={`flex items-center justify-between gap-3 px-3 py-2 cursor-pointer transition-colors ${
                            checked ? "bg-emerald-50/70" : "hover:bg-slate-50"
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleCustomerSelection(cust.uid)}
                              className="w-4 h-4 rounded accent-emerald-600 cursor-pointer shrink-0"
                            />
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-slate-900 truncate">
                                {cust.name}
                              </p>
                              <p className="text-[11px] text-slate-500 truncate">
                                {[cust.mobile, cust.village, cust.email].filter(Boolean).join(" • ") || cust.uid}
                              </p>
                            </div>
                          </div>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${
                              cust.hasToken
                                ? "bg-emerald-100 text-emerald-700"
                                : "bg-slate-100 text-slate-500"
                            }`}
                          >
                            {cust.hasToken ? `${cust.tokenCount} device${cust.tokenCount > 1 ? "s" : ""}` : "No token"}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>

                <p className="text-[11px] text-slate-500">
                  {selectedCustomerIds.size} selected ({selectedReachableCount} with active FCM tokens)
                </p>
              </div>
            )}

            {/* Title */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-bold text-slate-700">
                  Notification Title *
                </label>
                <span className="text-[11px] text-slate-400">{title.length}/120</span>
              </div>
              <input
                type="text"
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Fresh Mangoes Back in Stock!"
                className={`w-full px-3.5 py-2.5 rounded-xl border text-sm outline-none focus:ring-2 focus:border-transparent ${
                  hasAttemptedSubmit && !title.trim()
                    ? "border-rose-400 focus:ring-rose-500"
                    : "border-slate-200 focus:ring-emerald-500"
                }`}
              />
              {hasAttemptedSubmit && !title.trim() && (
                <p className="text-[11px] text-rose-600 mt-1 font-medium">
                  Notification title is required.
                </p>
              )}
            </div>

            {/* Message */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-bold text-slate-700">
                  Message Body *
                </label>
                <span className="text-[11px] text-slate-400">{message.length}/1000</span>
              </div>
              <textarea
                rows={3}
                maxLength={1000}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Write a clear message for your Zypso Mart customers..."
                className={`w-full px-3.5 py-2.5 rounded-xl border text-sm outline-none focus:ring-2 focus:border-transparent resize-y ${
                  hasAttemptedSubmit && !message.trim()
                    ? "border-rose-400 focus:ring-rose-500"
                    : "border-slate-200 focus:ring-emerald-500"
                }`}
              />
              {hasAttemptedSubmit && !message.trim() && (
                <p className="text-[11px] text-rose-600 mt-1 font-medium">
                  Notification message is required.
                </p>
              )}
            </div>

            {/* Link Notification to Product (Firestore Products Search & Select) */}
            <div ref={productDropdownRef} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wider">
                  <Link2 size={14} className="text-emerald-600" />
                  <span>Link Notification to Product (Optional)</span>
                </label>
                <span className="text-[11px] font-semibold text-slate-500">
                  {loadingProducts ? "Syncing..." : `${products.length} products`}
                </span>
              </div>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setIsProductDropdownOpen((prev) => !prev)}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border border-slate-200 bg-white hover:border-emerald-400 text-left transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {selectedProduct ? (
                      <>
                        {selectedProduct.imageUrl ? (
                          <img
                            src={selectedProduct.imageUrl}
                            alt={selectedProduct.name}
                            className="w-7 h-7 rounded-lg object-cover border border-slate-200 shrink-0"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <div className="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                            <Package size={14} />
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                            {selectedProduct.name}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            ID: {selectedProduct.id}
                            {selectedProduct.slug ? ` • Slug: ${selectedProduct.slug}` : ""}
                          </p>
                        </div>
                      </>
                    ) : (
                      <>
                        <Package size={16} className="text-slate-400 shrink-0" />
                        <span className="text-xs sm:text-sm text-slate-500 truncate">
                          Search and select a product from Firestore...
                        </span>
                      </>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {selectedProduct && (
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleClearSelectedProduct();
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.stopPropagation();
                            e.preventDefault();
                            handleClearSelectedProduct();
                          }
                        }}
                        className="p-1 rounded-md hover:bg-slate-100 text-slate-400 hover:text-rose-600 cursor-pointer"
                        title="Unlink product"
                      >
                        <X size={14} />
                      </span>
                    )}
                    <ChevronDown
                      size={16}
                      className={`text-slate-400 transition-transform ${
                        isProductDropdownOpen ? "rotate-180" : ""
                      }`}
                    />
                  </div>
                </button>

                {isProductDropdownOpen && (
                  <div className="absolute left-0 right-0 mt-1.5 z-30 bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden">
                    <div className="p-2 border-b border-slate-100 bg-slate-50">
                      <div className="relative">
                        <Search
                          size={14}
                          className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
                        />
                        <input
                          type="text"
                          autoFocus
                          value={productSearch}
                          onChange={(e) => setProductSearch(e.target.value)}
                          placeholder="Search by product name, category, ID, or slug..."
                          className="w-full pl-8 pr-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs outline-none focus:border-emerald-500"
                        />
                      </div>
                    </div>

                    <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
                      {loadingProducts ? (
                        <div className="p-4 text-center text-xs text-slate-500">
                          Loading products from Firestore...
                        </div>
                      ) : filteredProducts.length === 0 ? (
                        <div className="p-4 text-center text-xs text-slate-500">
                          No matching products found in Firestore catalog.
                        </div>
                      ) : (
                        filteredProducts.map((prod) => {
                          const isSelected = prod.id === selectedProductId;
                          const displayPrice =
                            prod.offerEnabled && prod.offerPrice ? prod.offerPrice : prod.price;
                          return (
                            <button
                              key={prod.id}
                              type="button"
                              onClick={() => handleSelectProduct(prod)}
                              className={`w-full px-3 py-2.5 flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer ${
                                isSelected ? "bg-emerald-50/80" : "hover:bg-slate-50"
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                {prod.imageUrl ? (
                                  <img
                                    src={prod.imageUrl}
                                    alt={prod.name}
                                    className="w-9 h-9 rounded-lg object-cover border border-slate-200 shrink-0"
                                    referrerPolicy="no-referrer"
                                  />
                                ) : (
                                  <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-400 flex items-center justify-center shrink-0">
                                    <Package size={15} />
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <p className="text-xs font-bold text-slate-900 truncate">
                                      {prod.name}
                                    </p>
                                    {!prod.isAvailable && (
                                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 shrink-0">
                                        Out of stock
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-[11px] text-slate-500 truncate">
                                    {prod.category || "Uncategorized"} • ₹{displayPrice}
                                    {prod.unit ? `/${prod.unit}` : ""}
                                  </p>
                                  <p className="text-[10px] text-slate-400 font-mono truncate">
                                    ID: {prod.id}
                                    {prod.slug ? ` • slug: ${prod.slug}` : ""}
                                  </p>
                                </div>
                              </div>
                              {isSelected && (
                                <Check size={16} className="text-emerald-600 shrink-0" />
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Selected Product Preview Card */}
              {selectedProduct && (
                <div className="bg-white rounded-xl border border-emerald-200 p-3 space-y-2 shadow-2xs">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-center gap-3 min-w-0">
                      {selectedProduct.imageUrl ? (
                        <img
                          src={selectedProduct.imageUrl}
                          alt={selectedProduct.name}
                          className="w-12 h-12 rounded-xl object-cover border border-slate-200 shrink-0"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center border border-emerald-100 shrink-0">
                          <Package size={20} />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="text-xs sm:text-sm font-extrabold text-slate-900 truncate">
                            {selectedProduct.name}
                          </h4>
                          <span
                            className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                              selectedProduct.isAvailable
                                ? "bg-emerald-100 text-emerald-700"
                                : "bg-rose-100 text-rose-700"
                            }`}
                          >
                            {selectedProduct.isAvailable ? "In Stock" : "Out of Stock"}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 mt-0.5">
                          {selectedProduct.category || "Product"} •{" "}
                          {selectedProduct.offerEnabled && selectedProduct.offerPrice ? (
                            <>
                              <span className="font-bold text-emerald-700">
                                ₹{selectedProduct.offerPrice}
                              </span>{" "}
                              <span className="line-through text-slate-400">
                                ₹{selectedProduct.price}
                              </span>
                            </>
                          ) : (
                            <span className="font-bold text-slate-900">
                              ₹{selectedProduct.price}
                            </span>
                          )}
                          {selectedProduct.unit ? ` / ${selectedProduct.unit}` : ""}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleClearSelectedProduct}
                      className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-rose-50 hover:text-rose-700 text-slate-600 text-[11px] font-bold shrink-0 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-2 border-t border-slate-100 text-[11px]">
                    <div className="bg-slate-50 rounded-lg px-2.5 py-1.5">
                      <span className="text-slate-400 font-semibold block">Firestore Product ID</span>
                      <code className="font-mono font-bold text-slate-800 break-all">
                        {selectedProduct.id}
                      </code>
                    </div>
                    <div className="bg-slate-50 rounded-lg px-2.5 py-1.5">
                      <span className="text-slate-400 font-semibold block">Product Slug</span>
                      <code className="font-mono font-bold text-slate-800 break-all">
                        {selectedProduct.slug || "Not set (uses Doc ID)"}
                      </code>
                    </div>
                  </div>

                  <div className="bg-emerald-50/70 border border-emerald-100 rounded-lg px-2.5 py-1.5 text-[11px] space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-emerald-800">
                        Generated Product HTTPS URL
                      </span>
                      {isManualClickOverride && (
                        <button
                          type="button"
                          onClick={handleResetToProductUrl}
                          className="text-[10px] font-bold text-emerald-700 underline cursor-pointer"
                        >
                          Use Generated URL
                        </button>
                      )}
                    </div>
                    <p className="font-mono text-emerald-900 break-all">
                      {generatedSelectedProductUrl}
                    </p>
                    <p className="text-[10px] text-emerald-700">
                      FCM payload includes <code className="font-mono">productId</code>,{" "}
                      <code className="font-mono">productSlug</code>,{" "}
                      <code className="font-mono">clickUrl</code> &amp;{" "}
                      <code className="font-mono">webpush.fcmOptions.link</code>.
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Optional Image URL & Click URL */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Optional Image URL
                </label>
                <div className="relative">
                  <ImageIcon size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    inputMode="url"
                    value={imageUrl}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setImageUrl(nextVal);
                      const check = validatePushMediaUrl(nextVal);
                      setImagePreviewStatus(nextVal.trim() && check.valid ? "loading" : "idle");
                    }}
                    placeholder="https://example.com/banner.jpg"
                    className={`w-full pl-9 pr-3 py-2 rounded-xl border text-xs sm:text-sm outline-none focus:ring-2 focus:border-transparent ${
                      showImageUrlError
                        ? "border-rose-400 focus:ring-rose-500 bg-rose-50/30"
                        : "border-slate-200 focus:ring-emerald-500"
                    }`}
                  />
                </div>
                {showImageUrlError ? (
                  <p className="text-[11px] text-rose-600 mt-1 font-medium">
                    {imageValidation.error}
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-400 mt-1">
                    Leave blank to send without an image.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Click URL {selectedProduct ? "(Auto-filled or Manual)" : "(Optional)"}
                </label>
                <div className="relative">
                  <ExternalLink size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={clickUrl}
                    onChange={(e) => setClickUrl(e.target.value)}
                    onBlur={handleClickUrlBlur}
                    placeholder={generatedSelectedProductUrl || "https://zypsomart.in or /orders"}
                    className={`w-full pl-9 pr-3 py-2 rounded-xl border text-xs sm:text-sm outline-none focus:ring-2 focus:border-transparent ${
                      showClickUrlError
                        ? "border-rose-400 focus:ring-rose-500 bg-rose-50/30"
                        : "border-slate-200 focus:ring-emerald-500"
                    }`}
                  />
                </div>
                {showClickUrlError ? (
                  <p className="text-[11px] text-rose-600 mt-1 font-medium">
                    {clickValidation.error}
                  </p>
                ) : clickUrl.trim() && clickValidation.normalized ? (
                  <p className="text-[11px] text-emerald-700 mt-1 font-medium truncate">
                    Normalized: {clickValidation.value}
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-400 mt-1">
                    Accepts https:// links, domains, or /orders paths.
                  </p>
                )}
              </div>
            </div>

            {/* Safe Image Preview (ONLY rendered when URL passes strict validation) */}
            {canRenderImagePreview && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 space-y-1.5">
                {imagePreviewStatus !== "error" ? (
                  <img
                    src={imageValidation.value}
                    alt="Notification banner preview"
                    className="w-full max-h-36 object-cover rounded-lg"
                    referrerPolicy="no-referrer"
                    onLoad={() => setImagePreviewStatus("loaded")}
                    onError={() => setImagePreviewStatus("error")}
                  />
                ) : (
                  <div className="flex items-center gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                    <AlertTriangle size={14} className="shrink-0 text-amber-600" />
                    <span>
                      Image URL is syntactically valid, but preview could not load in the browser. Ensure the image URL is publicly accessible.
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Delivery Feedback Banner */}
            {sendResult && (
              <div
                className={`p-3.5 rounded-xl border text-xs sm:text-sm ${
                  sendResult.type === "success"
                    ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                    : sendResult.type === "partial"
                    ? "bg-amber-50 border-amber-200 text-amber-900"
                    : "bg-red-50 border-red-200 text-red-800"
                }`}
              >
                <p className="font-bold">{sendResult.text}</p>
                {sendResult.campaign && (
                  <div className="flex flex-wrap gap-3 mt-1.5 text-xs">
                    <span className="font-semibold text-emerald-700">
                      Successful: {sendResult.campaign.successCount}
                    </span>
                    <span className="font-semibold text-rose-700">
                      Failed: {sendResult.campaign.failureCount}
                    </span>
                    <span className="font-semibold text-slate-600">
                      Invalid Tokens Cleaned: {sendResult.campaign.invalidTokensRemoved}
                    </span>
                  </div>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={isSending}
              className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold py-3 px-4 rounded-xl shadow-md shadow-emerald-600/20 transition-all active:scale-[0.99] flex items-center justify-center gap-2 cursor-pointer"
            >
              {isSending ? (
                <>
                  <RefreshCcw size={17} className="animate-spin" />
                  <span>Sending Notification...</span>
                </>
              ) : (
                <>
                  <Send size={17} />
                  <span>Send Notification</span>
                </>
              )}
            </button>
          </form>
        </section>

        {/* Right: Notification History */}
        <section className="lg:col-span-6 bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center border border-slate-200">
                <History size={18} />
              </div>
              <div>
                <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                  Delivery History
                </h3>
                <p className="text-xs text-slate-500">
                  Recent broadcasts with success & failure counts
                </p>
              </div>
            </div>
            <span className="text-xs font-bold text-slate-500">
              {filteredHistory.length} records
            </span>
          </div>

          <div className="divide-y divide-slate-100 max-h-[760px] overflow-y-auto">
            {loadingData ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Loading notification history...
              </div>
            ) : filteredHistory.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <Smartphone size={36} className="mx-auto text-slate-300" />
                <p className="text-sm font-bold text-slate-700">No notifications sent yet</p>
                <p className="text-xs text-slate-500">
                  Sent customer campaigns and delivery metrics will appear here.
                </p>
              </div>
            ) : (
              filteredHistory.map((item) => (
                <div key={item.id} className="p-4 sm:p-5 space-y-2.5 hover:bg-slate-50/70 transition-colors">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="font-bold text-slate-900 text-sm truncate">
                          {item.title}
                        </h4>
                        <span
                          className={`text-[10px] font-black px-2 py-0.5 rounded-md uppercase tracking-wider ${
                            item.status === "sent"
                              ? "bg-emerald-100 text-emerald-700"
                              : item.status === "partial"
                              ? "bg-amber-100 text-amber-800"
                              : "bg-rose-100 text-rose-700"
                          }`}
                        >
                          {item.status}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 mt-1 whitespace-pre-line">
                        {item.message}
                      </p>
                      {(item.productId || item.clickUrl) && (
                        <div className="flex flex-wrap items-center gap-2 mt-1.5 text-[11px]">
                          {item.productId && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                              <Package size={11} />
                              <span>
                                {item.productName || item.productId}
                              </span>
                            </span>
                          )}
                          {item.clickUrl && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 font-mono truncate max-w-full">
                              <ExternalLink size={11} className="shrink-0" />
                              <span className="truncate">{item.clickUrl}</span>
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleReuseCampaign(item)}
                      className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold flex items-center gap-1 shrink-0 cursor-pointer"
                      title="Load into composer"
                    >
                      <RotateCcw size={12} />
                      <span>Reuse</span>
                    </button>
                  </div>

                  {item.imageUrl && validatePushMediaUrl(item.imageUrl).valid && (
                    <img
                      src={item.imageUrl}
                      alt={item.title}
                      className="w-full max-h-28 object-cover rounded-lg border border-slate-200"
                      referrerPolicy="no-referrer"
                    />
                  )}

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 pt-1">
                    <span className="flex items-center gap-1">
                      <Clock size={12} />
                      {formatTimestamp(item.sentAt)}
                    </span>
                    <span className="font-semibold text-slate-700">
                      {item.targetType === "all"
                        ? `All Customers (${item.totalTokensTargeted} tokens)`
                        : `${item.targetCustomerCount} Selected (${item.totalTokensTargeted} tokens)`}
                    </span>
                    <span className="font-bold text-emerald-700">
                      ✓ {item.successCount} Delivered
                    </span>
                    <span className="font-bold text-rose-600">
                      ✕ {item.failureCount} Failed
                    </span>
                    {item.invalidTokensRemoved > 0 && (
                      <span className="font-semibold text-amber-700">
                        {item.invalidTokensRemoved} expired tokens removed
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
