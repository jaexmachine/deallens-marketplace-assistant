(function initDealBreakerBusiness(root) {
  "use strict";

  function finite(value) { return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)); }

  function actualOutcome(item) {
    const required = [item?.actualPurchasePrice, item?.actualRepairCost, item?.actualTransportCost, item?.actualResalePrice];
    if (!required.every(finite)) return null;
    const purchase = Number(item.actualPurchasePrice);
    const repairs = Number(item.actualRepairCost);
    const transport = Number(item.actualTransportCost);
    const resale = Number(item.actualResalePrice);
    const totalCost = purchase + repairs + transport;
    return {
      purchase, repairs, transport, resale, totalCost,
      profit: resale - totalCost,
      roi: totalCost > 0 ? (resale - totalCost) / totalCost * 100 : null,
      daysToSell: finite(item.daysToSell) ? Number(item.daysToSell) : null
    };
  }

  function priceBand(value) {
    if (!finite(value)) return "Unknown purchase price";
    const amount = Number(value);
    if (amount < 5000) return "Under ₱5k";
    if (amount < 10000) return "₱5k–₱9,999";
    if (amount < 20000) return "₱10k–₱19,999";
    if (amount < 35000) return "₱20k–₱34,999";
    return "₱35k+";
  }

  function groups(rows, keyFor) {
    const map = new Map();
    rows.forEach(({ item, outcome }) => {
      const key = keyFor(item, outcome) || "Not recorded";
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(outcome);
    });
    return [...map].map(([label, values]) => ({
      label, sampleSize: values.length,
      totalProfit: values.reduce((sum, value) => sum + value.profit, 0),
      averageProfit: values.reduce((sum, value) => sum + value.profit, 0) / values.length,
      averageRoi: values.filter(value => value.roi !== null).length
        ? values.reduce((sum, value) => sum + (value.roi ?? 0), 0) / values.filter(value => value.roi !== null).length : null,
      averageDaysToSell: values.filter(value => value.daysToSell !== null).length
        ? values.reduce((sum, value) => sum + (value.daysToSell ?? 0), 0) / values.filter(value => value.daysToSell !== null).length : null
    })).sort((a, b) => b.averageProfit - a.averageProfit);
  }

  function summarize(listings = []) {
    const rows = listings.filter(item => item?.dealStatus === "sold")
      .map(item => ({ item, outcome: actualOutcome(item) }))
      .filter(row => row.outcome);
    const totalProfit = rows.reduce((sum, row) => sum + row.outcome.profit, 0);
    const totalCost = rows.reduce((sum, row) => sum + row.outcome.totalCost, 0);
    return {
      salesCount: rows.length,
      incompleteSoldCount: listings.filter(item => item?.dealStatus === "sold" && !actualOutcome(item)).length,
      totalRevenue: rows.reduce((sum, row) => sum + row.outcome.resale, 0),
      totalCost,
      totalProfit,
      averageProfit: rows.length ? totalProfit / rows.length : null,
      overallRoi: totalCost > 0 ? totalProfit / totalCost * 100 : null,
      averageDaysToSell: rows.filter(row => row.outcome.daysToSell !== null).length
        ? rows.reduce((sum, row) => sum + (row.outcome.daysToSell ?? 0), 0) / rows.filter(row => row.outcome.daysToSell !== null).length : null,
      byModel: groups(rows, item => item.logModel || item.specs?.model || item.title),
      byCpu: groups(rows, item => item.logCpu || item.specs?.cpu),
      byRam: groups(rows, item => finite(item.logRamGb) ? `${item.logRamGb} GB` : finite(item.specs?.ramGb) ? `${item.specs.ramGb} GB` : "RAM unknown"),
      byStorage: groups(rows, item => finite(item.logStorageGb) ? `${item.logStorageGb} GB` : finite(item.specs?.storageGb) ? `${item.specs.storageGb} GB` : "Storage unknown"),
      byPurchaseBand: groups(rows, (_item, outcome) => priceBand(outcome.purchase))
    };
  }

  const api = { actualOutcome, priceBand, summarize };
  root.DealBreakerBusiness = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
