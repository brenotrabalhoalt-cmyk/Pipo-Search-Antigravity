(() => {
  const form = document.getElementById("search-form");
  const queryInput = document.getElementById("query-input");
  const platformSelect = document.getElementById("platform-select");
  const submitBtn = document.getElementById("submit-btn");
  const statusArea = document.getElementById("status-area");
  const errorArea = document.getElementById("error-area");
  const warningsArea = document.getElementById("warnings-area");
  const originalSection = document.getElementById("original-section");
  const originalContainer = document.getElementById("original-container");
  const productsSection = document.getElementById("products-section");
  const productsContainer = document.getElementById("products-container");
  const chatHistory = document.getElementById("chat-history");

  let isSearching = false;

  const brlFormatter = new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  });

  function formatPrice(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      return "Preço indisponível";
    }
    return brlFormatter.format(value);
  }

  function formatPlatform(platform) {
    return platform === "shopee" ? "Shopee" : "Mercado Livre";
  }

  function setLoading(loading) {
    isSearching = loading;
    submitBtn.disabled = loading;
    queryInput.disabled = loading;
    platformSelect.disabled = loading;
    statusArea.hidden = !loading;
  }

  function clearFeedback() {
    errorArea.hidden = true;
    errorArea.textContent = "";
    warningsArea.hidden = true;
    warningsArea.innerHTML = "";
  }

  function appendChatLog(query, platform) {
    const entry = document.createElement("div");
    entry.className = "chat-entry";
    entry.textContent = `Você (${platform}): ${query}`;
    chatHistory.appendChild(entry);
  }

  function createProductCard(item) {
    const card = document.createElement("article");
    card.className = "product-card";
    if (item.isCheapest) {
      card.setAttribute("data-cheapest", "true");
    }

    if (item.isCheapest) {
      const badge = document.createElement("span");
      badge.className = "cheapest-badge";
      badge.textContent = "Menor preço";
      card.appendChild(badge);
    }

    if (item.image) {
      const img = document.createElement("img");
      img.src = item.image;
      img.alt = item.name;
      img.loading = "lazy";
      card.appendChild(img);
    }

    const platformEl = document.createElement("small");
    platformEl.textContent = formatPlatform(item.platform);
    card.appendChild(platformEl);

    const nameEl = document.createElement("strong");
    nameEl.textContent = item.name;
    card.appendChild(nameEl);

    const priceEl = document.createElement("div");
    priceEl.textContent = formatPrice(item.price);
    if (typeof item.originalPrice === "number" && item.originalPrice > item.price && item.price > 0) {
      const oldPrice = document.createElement("s");
      oldPrice.textContent = ` ${formatPrice(item.originalPrice)}`;
      priceEl.appendChild(oldPrice);
    }
    card.appendChild(priceEl);

    const metaParts = [];
    if (typeof item.rating === "number" && item.rating > 0) {
      metaParts.push(`Avaliação: ${item.rating.toFixed(1)}`);
    }
    if (typeof item.sales === "number" && item.sales > 0) {
      metaParts.push(`Vendas: ${item.sales}`);
    }
    if (metaParts.length > 0) {
      const metaEl = document.createElement("small");
      metaEl.textContent = metaParts.join(" | ");
      card.appendChild(metaEl);
    }

    if (item.affiliate === false) {
      const fallbackNote = document.createElement("small");
      fallbackNote.textContent = "Link direto (sem conversão de afiliado)";
      card.appendChild(fallbackNote);
    }

    const linkEl = document.createElement("a");
    linkEl.href = item.link;
    linkEl.target = "_blank";
    linkEl.rel = "noopener noreferrer";
    linkEl.textContent = "Abrir oferta";
    card.appendChild(linkEl);

    return card;
  }

  function renderResults(data) {
    if (Array.isArray(data.warnings) && data.warnings.length > 0) {
      warningsArea.innerHTML = "";
      for (const msg of data.warnings) {
        const li = document.createElement("li");
        li.textContent = msg;
        warningsArea.appendChild(li);
      }
      warningsArea.hidden = false;
    }

    originalContainer.innerHTML = "";
    if (data.original) {
      originalContainer.className = "product-list";
      originalContainer.appendChild(createProductCard(data.original));
      originalSection.hidden = false;
    } else {
      originalSection.hidden = true;
    }

    productsContainer.innerHTML = "";
    if (Array.isArray(data.products) && data.products.length > 0) {
      productsContainer.className = "product-list";
      for (const item of data.products) {
        productsContainer.appendChild(createProductCard(item));
      }
      productsSection.hidden = false;
    } else {
      const empty = document.createElement("p");
      empty.textContent = "Nenhum produto encontrado.";
      productsContainer.appendChild(empty);
      productsSection.hidden = false;
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (isSearching) return;

    const query = queryInput.value.trim();
    if (!query) return;

    const platform = platformSelect.value;
    clearFeedback();
    setLoading(true);
    appendChatLog(query, platform);

    try {
      const response = await fetch("/api/search", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query, platform }),
      });

      const payload = await response.json().catch(() => ({}));

      if (!response.ok) {
        errorArea.textContent = payload.error || `Erro na busca (status ${response.status}).`;
        errorArea.hidden = false;
        return;
      }

      renderResults(payload);
    } catch {
      errorArea.textContent = "Erro de conexão com o servidor. Tente novamente.";
      errorArea.hidden = false;
    } finally {
      setLoading(false);
    }
  });
})();
