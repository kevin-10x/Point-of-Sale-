(function () {
  const csrfToken = document.querySelector('input[name="csrf_token"]')?.value || "";
  const taxRate = Number(window.POS_CONFIG?.taxRate || 0);
  const loyaltyPointValue = Number(window.POS_CONFIG?.loyaltyPointValue || 10);
  const toastEl = document.getElementById("posToast");
  let toastTimer;

  function showToast(msg, isError = false) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.className = "pos-toast show" + (isError ? " error" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.className = "pos-toast";
    }, 2400);
  }

  function formatMoney(n) {
    return Math.round(Number(n) || 0).toLocaleString("en-US");
  }

  async function apiPost(url, body) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRFToken": csrfToken,
      },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  // State
  let currentSubtotal = Number(window.POS_CONFIG?.initialSubtotal || 0);
  let activeCategory = "all";
  let viewMode = localStorage.getItem("pos_view_mode") || "grid";

  // Elements
  const cartBody = document.getElementById("cartBody");
  const cartCountEl = document.getElementById("cartCount");
  const subtotalEl = document.getElementById("summarySubtotal");
  const discountRow = document.getElementById("summaryDiscountRow");
  const discountValEl = document.getElementById("summaryDiscount");
  const loyaltyRow = document.getElementById("summaryLoyaltyRow");
  const loyaltyValEl = document.getElementById("summaryLoyalty");
  const taxRow = document.getElementById("summaryTaxRow");
  const taxValEl = document.getElementById("summaryTax");
  const totalEl = document.getElementById("summaryTotal");
  const checkoutBtn = document.getElementById("checkoutBtn");
  const saveQuoteBtn = document.getElementById("saveQuoteBtn");
  const holdBtn = document.getElementById("holdCartBtn");
  const clearBtn = document.getElementById("clearCartBtn");
  const discountInput = document.getElementById("discountAmount");
  const discountTypeSelect = document.getElementById("discountType");
  const paymentMethod = document.getElementById("paymentMethod");
  const mpesaPhoneGroup = document.getElementById("mpesaPhoneGroup");
  const cashTenderGroup = document.getElementById("cashTenderGroup");
  const splitPaymentGroup = document.getElementById("splitPaymentGroup");
  const accountNoteGroup = document.getElementById("accountNoteGroup");
  const splitCashInput = document.getElementById("splitCash");
  const splitMpesaInput = document.getElementById("splitMpesa");
  const splitCardInput = document.getElementById("splitCard");
  const splitRemainingEl = document.getElementById("splitRemaining");
  const customerSelect = document.getElementById("customerId");
  const loyaltyRedeemGroup = document.getElementById("loyaltyRedeemGroup");
  const availablePointsEl = document.getElementById("availablePoints");
  const pointsToRedeemInput = document.getElementById("pointsToRedeem");
  const amountTendered = document.getElementById("amountTendered");
  const changeDueEl = document.getElementById("changeDue");
  const searchInput = document.getElementById("productSearch");
  const heldListContainer = document.getElementById("heldListContainer");

  function getSelectedCustomerPoints() {
    if (!customerSelect) return 0;
    const opt = customerSelect.options[customerSelect.selectedIndex];
    return opt ? Math.max(0, parseInt(opt.dataset.points || "0", 10)) : 0;
  }

  function getCurrentGrandTotal() {
    const rawDiscount = Math.max(0, Number(discountInput?.value) || 0);
    const dtype = discountTypeSelect?.value || "fixed";
    const manualDiscount =
      dtype === "percent"
        ? (currentSubtotal * Math.min(100, rawDiscount)) / 100
        : Math.min(currentSubtotal, rawDiscount);

    const availPts = getSelectedCustomerPoints();
    const reqPts = Math.max(0, Math.floor(Number(pointsToRedeemInput?.value) || 0));
    const maxPtsForSubtotal = Math.floor(Math.max(0, currentSubtotal - manualDiscount) / loyaltyPointValue);
    const usablePts = availPts > 0 ? Math.min(availPts, reqPts, maxPtsForSubtotal) : 0;
    const loyaltyDiscount = usablePts * loyaltyPointValue;

    const afterDiscount = Math.max(0, currentSubtotal - manualDiscount - loyaltyDiscount);
    const tax = taxRate > 0 ? (afterDiscount * taxRate) / 100 : 0;
    const grandTotal = afterDiscount + tax;
    return { manualDiscount, loyaltyDiscount, usablePts, tax, grandTotal };
  }

  function computeTotals() {
    const { manualDiscount, loyaltyDiscount, tax, grandTotal } = getCurrentGrandTotal();

    if (subtotalEl) subtotalEl.textContent = `KSh ${formatMoney(currentSubtotal)}`;
    if (discountRow && discountValEl) {
      discountRow.style.display = manualDiscount > 0 ? "flex" : "none";
      discountValEl.textContent = `- KSh ${formatMoney(manualDiscount)}`;
    }
    if (loyaltyRow && loyaltyValEl) {
      loyaltyRow.style.display = loyaltyDiscount > 0 ? "flex" : "none";
      loyaltyValEl.textContent = `- KSh ${formatMoney(loyaltyDiscount)}`;
    }
    if (taxRow && taxValEl) {
      taxRow.style.display = taxRate > 0 ? "flex" : "none";
      taxValEl.textContent = `KSh ${formatMoney(tax)}`;
    }
    if (totalEl) totalEl.textContent = `KSh ${formatMoney(grandTotal)}`;

    if (changeDueEl && amountTendered) {
      const tendered = Number(amountTendered.value);
      if (!amountTendered.value || isNaN(tendered)) {
        changeDueEl.textContent = "KSh 0";
      } else {
        const diff = tendered - grandTotal;
        changeDueEl.textContent = diff >= 0 ? `KSh ${formatMoney(diff)}` : `Short KSh ${formatMoney(-diff)}`;
        changeDueEl.className = "mono " + (diff >= 0 ? "status-text ok" : "status-text err");
      }
    }

    if (splitRemainingEl) {
      const allocated =
        (Number(splitCashInput?.value) || 0) +
        (Number(splitMpesaInput?.value) || 0) +
        (Number(splitCardInput?.value) || 0);
      const rem = grandTotal - allocated;
      if (Math.abs(rem) <= 1) {
        splitRemainingEl.textContent = "Balanced";
        splitRemainingEl.className = "mono status-text ok";
      } else if (rem > 0) {
        splitRemainingEl.textContent = `KSh ${formatMoney(rem)}`;
        splitRemainingEl.className = "mono status-text warn";
      } else {
        splitRemainingEl.textContent = `Over KSh ${formatMoney(-rem)}`;
        splitRemainingEl.className = "mono status-text err";
      }
    }
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderCart(snapshot) {
    if (!snapshot || !cartBody) return;
    currentSubtotal = snapshot.subtotal || 0;
    const items = snapshot.items || [];

    if (cartCountEl) {
      cartCountEl.textContent = snapshot.count > 0 ? `${snapshot.count} item${snapshot.count === 1 ? "" : "s"}` : "Empty";
    }
    if (checkoutBtn) checkoutBtn.disabled = items.length === 0;
    if (saveQuoteBtn) saveQuoteBtn.disabled = items.length === 0;
    if (holdBtn) holdBtn.disabled = items.length === 0;
    if (clearBtn) clearBtn.disabled = items.length === 0;

    if (items.length === 0) {
      cartBody.innerHTML = `<div class="cart-empty">Select a product or scan a barcode to start an order.</div>`;
    } else {
      cartBody.innerHTML = items
        .map(
          (item) => `
          <div class="cart-row" data-product-id="${item.product_id}">
            <div style="min-width:0;">
              <div class="cart-row-name">${escapeHtml(item.name)}</div>
              <div class="cart-row-unit">KSh ${formatMoney(item.price)} each</div>
            </div>
            <div class="cart-row-total">KSh ${formatMoney(item.subtotal)}</div>
            <div class="d-flex align-items-center gap-2">
              <div class="qty-stepper">
                <button type="button" class="qty-dec" data-id="${item.product_id}" data-qty="${item.quantity - 1}" aria-label="Decrease quantity">−</button>
                <span>${item.quantity}</span>
                <button type="button" class="qty-inc" data-id="${item.product_id}" data-qty="${item.quantity + 1}" aria-label="Increase quantity">+</button>
              </div>
              <span style="font-size:11.5px; color:var(--text-muted);">${item.stock} left</span>
            </div>
            <div style="text-align:right;">
              <button type="button" class="cart-remove" data-id="${item.product_id}" aria-label="Remove item">×</button>
            </div>
          </div>`
        )
        .join("");
    }

    bindCartControls();
    computeTotals();
  }

  function renderHeldSales(heldSales) {
    if (!heldListContainer) return;
    if (!heldSales || heldSales.length === 0) {
      heldListContainer.innerHTML = "";
      heldListContainer.style.display = "none";
      return;
    }
    heldListContainer.style.display = "flex";
    heldListContainer.innerHTML =
      `<span style="font-size:12px; font-weight:600; color:var(--text-muted);">Held orders:</span>` +
      heldSales
        .map(
          (h) => `
          <div class="held-item">
            <span><strong>${escapeHtml(h.label)}</strong> · ${h.item_count} · KSh ${formatMoney(h.subtotal)}</span>
            <button type="button" class="btn btn-sm btn-primary resume-held-btn" data-id="${h.id}" style="min-height:24px; padding:2px 8px; font-size:11.5px;">Resume</button>
            <button type="button" class="cart-remove delete-held-btn" data-id="${h.id}" aria-label="Delete held order" style="padding:0 2px;">×</button>
          </div>`
        )
        .join("");

    heldListContainer.querySelectorAll(".resume-held-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await apiPost(`/sales/cart/resume/${btn.dataset.id}`);
          renderCart(res.cart);
          renderHeldSales(res.heldSales);
          showToast("Held order resumed.");
        } catch (e) {
          showToast(e.message, true);
        }
      });
    });

    heldListContainer.querySelectorAll(".delete-held-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await apiPost(`/sales/cart/held/${btn.dataset.id}/delete`);
          renderHeldSales(res.heldSales);
        } catch (e) {
          showToast(e.message, true);
        }
      });
    });
  }

  function bindCartControls() {
    cartBody?.querySelectorAll(".qty-dec, .qty-inc").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await apiPost("/sales/cart/update", {
            product_id: parseInt(btn.dataset.id, 10),
            quantity: parseInt(btn.dataset.qty, 10),
          });
          renderCart(res.cart);
        } catch (e) {
          showToast(e.message, true);
        }
      });
    });

    cartBody?.querySelectorAll(".cart-remove").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await apiPost("/sales/cart/remove", {
            product_id: parseInt(btn.dataset.id, 10),
          });
          renderCart(res.cart);
        } catch (e) {
          showToast(e.message, true);
        }
      });
    });
  }

  async function addProduct(productId, name) {
    try {
      const res = await apiPost("/sales/cart/add", {
        product_id: parseInt(productId, 10),
        quantity: 1,
      });
      renderCart(res.cart);
      if (name) showToast(`Added ${name}`);
    } catch (e) {
      showToast(e.message, true);
    }
  }

  // Bind catalog clicks (grid + table)
  document.querySelectorAll(".js-add-product").forEach((el) => {
    el.addEventListener("click", () => {
      if (el.disabled) return;
      addProduct(el.dataset.id, el.dataset.name);
    });
  });

  // Clear cart
  clearBtn?.addEventListener("click", async () => {
    try {
      const res = await apiPost("/sales/cart/clear");
      renderCart(res.cart);
      showToast("Cart cleared.");
    } catch (e) {
      showToast(e.message, true);
    }
  });

  // Hold cart
  holdBtn?.addEventListener("click", async () => {
    const labelInput = document.getElementById("holdLabelInput");
    const label = labelInput?.value.trim() || `Order ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    try {
      const res = await apiPost("/sales/cart/hold", { label });
      renderCart(res.cart);
      renderHeldSales(res.heldSales);
      if (labelInput) labelInput.value = "";
      showToast(`Parked "${label}".`);
    } catch (e) {
      showToast(e.message, true);
    }
  });

  // Category & search filtering
  function applyCatalogFilter() {
    const q = (searchInput?.value || "").trim().toLowerCase();
    document.querySelectorAll("[data-product-item]").forEach((el) => {
      const name = (el.dataset.name || "").toLowerCase();
      const barcode = (el.dataset.barcode || "").toLowerCase();
      const cat = el.dataset.category || "";
      const matchesCat = activeCategory === "all" || cat === activeCategory;
      const matchesQuery = !q || name.includes(q) || barcode.includes(q);
      el.style.display = matchesCat && matchesQuery ? "" : "none";
    });
  }

  document.querySelectorAll(".js-cat-filter").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".js-cat-filter").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeCategory = btn.dataset.category;
      applyCatalogFilter();
    });
  });

  searchInput?.addEventListener("input", applyCatalogFilter);
  searchInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const q = searchInput.value.trim().toLowerCase();
      if (!q) return;
      // Prefer exact barcode match first, then first visible card
      const items = Array.from(document.querySelectorAll(".pos-item-card")).filter(
        (el) => el.style.display !== "none" && !el.disabled
      );
      const exact = items.find((el) => (el.dataset.barcode || "").toLowerCase() === q);
      const target = exact || items[0];
      if (target) {
        addProduct(target.dataset.id, target.dataset.name);
        searchInput.value = "";
        applyCatalogFilter();
      }
    }
  });

  // Keyboard shortcut: "/" to focus search
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      searchInput?.focus();
    }
  });

  // Grid / List toggle
  const gridView = document.getElementById("posGridView");
  const tableView = document.getElementById("posTableView");
  function setView(mode) {
    viewMode = mode;
    localStorage.setItem("pos_view_mode", mode);
    if (gridView) gridView.style.display = mode === "grid" ? "grid" : "none";
    if (tableView) tableView.style.display = mode === "table" ? "block" : "none";
    document.querySelectorAll(".js-view-toggle").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === mode);
    });
  }
  document.querySelectorAll(".js-view-toggle").forEach((btn) => {
    btn.addEventListener("click", () => setView(btn.dataset.view));
  });
  setView(viewMode);

  // Payment method toggle
  function syncPaymentFields() {
    const method = paymentMethod?.value || "cash";
    if (mpesaPhoneGroup) mpesaPhoneGroup.style.display = method === "mpesa" ? "block" : "none";
    if (cashTenderGroup) cashTenderGroup.style.display = method === "cash" ? "block" : "none";
    if (splitPaymentGroup) splitPaymentGroup.style.display = method === "split" ? "block" : "none";
    if (accountNoteGroup) accountNoteGroup.style.display = method === "account" ? "block" : "none";
    computeTotals();
  }
  paymentMethod?.addEventListener("change", syncPaymentFields);
  syncPaymentFields();

  // Customer loyalty redemption visibility
  function syncLoyaltyFields() {
    const pts = getSelectedCustomerPoints();
    if (loyaltyRedeemGroup) {
      loyaltyRedeemGroup.style.display = pts > 0 ? "block" : "none";
    }
    if (availablePointsEl) availablePointsEl.textContent = String(pts);
    if (pointsToRedeemInput) {
      pointsToRedeemInput.max = String(pts);
      if (pts === 0) pointsToRedeemInput.value = "0";
    }
    computeTotals();
  }
  customerSelect?.addEventListener("change", syncLoyaltyFields);
  pointsToRedeemInput?.addEventListener("input", computeTotals);
  splitCashInput?.addEventListener("input", computeTotals);
  splitMpesaInput?.addEventListener("input", computeTotals);
  splitCardInput?.addEventListener("input", computeTotals);
  syncLoyaltyFields();

  // Live total recalculations
  discountInput?.addEventListener("input", computeTotals);
  discountTypeSelect?.addEventListener("change", computeTotals);
  amountTendered?.addEventListener("input", computeTotals);

  // Quick cash preset buttons
  document.querySelectorAll(".js-cash-preset").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!amountTendered) return;
      if (btn.dataset.amount === "exact") {
        amountTendered.value = Math.round(getCurrentGrandTotal().grandTotal);
      } else {
        amountTendered.value = btn.dataset.amount;
      }
      computeTotals();
    });
  });

  // Initial binding
  bindCartControls();
  renderHeldSales(window.POS_CONFIG?.initialHeld || []);
  computeTotals();
})();
