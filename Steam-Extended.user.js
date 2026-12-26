// ==UserScript==
// @name         Steam Extended
// @namespace    steam-extended
// @version      6.34.16
// @description  Steam Extended: конвертация цен (20 валют, включая RSD) в нативном стиле Steam, алфавитная сортировка в выборе валют, двухстрочные скидки на главной странице с выравниванием по колонкам, сохранение исходной высоты подложек, единая чёрная плашка в наборах, однострочные DLC с флагами у серых цен, адаптивный баннер, чистые цены и двойные скидки без зачёркивания, округление цен, калькулятор в конвертере, экономия в баннере и корзине, расчёт баланса, поддержка SPA-переходов Steam.
// @author       TheUserIsNotFound
// @icon         https://store.steampowered.com/favicon.ico
// @homepageURL  https://github.com/TheUserIsNotFound/Steam-Extended
// @supportURL   https://github.com/TheUserIsNotFound/Steam-Extended/issues
// @updateURL    https://github.com/TheUserIsNotFound/Steam-Extended/releases/latest/download/Steam-Extended.user.js
// @downloadURL  https://github.com/TheUserIsNotFound/Steam-Extended/releases/latest/download/Steam-Extended.user.js
// @match        https://store.steampowered.com/*
// @match        https://steamcommunity.com/*
// @connect      open.er-api.com
// @connect      cdn.jsdelivr.net
// @connect      store.steampowered.com
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_addValueChangeListener
// @run-at       document-end
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    if (!document.body || (document.contentType && !document.contentType.includes('html'))) return;

    /* ================= КОНСТАНТЫ ================= */
    const APP_NAME               = 'Steam Extended';
    const FAIL_BACKOFF_MS        = 10 * 60 * 1000;
    const WALLET_FAIL_BACKOFF_MS = 30 * 1000;
    const WALLET_CACHE_TTL_MS    = 24 * 60 * 60 * 1000;
    const NET_TIMEOUT_MS         = 8000;
    const NET_WATCHDOG_MS        = 10000;
    const DEBOUNCE_MS            = 100;
    const MAX_CONV_VAL           = 1e12;
    const MIN_RATE               = 0.00001;
    const MAX_RATE               = 10000000;
    const CART_GAP_PX            = 10;

    // 20 популярных валют (единый справочник для «Валюты» и «Конвертер валют»)
    const CURRENCIES_LIST = [
        { code: 'RUB', name: 'Российский рубль',     short: 'рубль',         rateUnit: 'рубля',         flag: 'ru' },
        { code: 'UAH', name: 'Украинская гривна',    short: 'гривна',        rateUnit: 'гривны',        flag: 'ua' },
        { code: 'KZT', name: 'Казахстанский тенге',  short: 'тенге',         rateUnit: 'тенге',         flag: 'kz' },
        { code: 'USD', name: 'Доллар США',           short: 'доллар',        rateUnit: 'доллара',       flag: 'us' },
        { code: 'EUR', name: 'Евро',                 short: 'евро',          rateUnit: 'евро',          flag: 'eu' },
        { code: 'BYN', name: 'Белорусский рубль',    short: 'бел. рубль',    rateUnit: 'бел. рубля',    flag: 'by' },
        { code: 'TRY', name: 'Турецкая лира',        short: 'лира',          rateUnit: 'лиры',          flag: 'tr' },
        { code: 'GBP', name: 'Фунт стерлингов',      short: 'фунт',          rateUnit: 'фунта',         flag: 'gb' },
        { code: 'CNY', name: 'Китайский юань',       short: 'юань',          rateUnit: 'юаня',          flag: 'cn' },
        { code: 'JPY', name: 'Японская иена',        short: 'иена',          rateUnit: 'иены',          flag: 'jp' },
        { code: 'PLN', name: 'Польский злотый',      short: 'злотый',        rateUnit: 'злотого',       flag: 'pl' },
        { code: 'RSD', name: 'Сербский динар',       short: 'динар',         rateUnit: 'динара',        flag: 'rs' },
        { code: 'CAD', name: 'Канадский доллар',     short: 'кан. доллар',   rateUnit: 'кан. доллара',  flag: 'ca' },
        { code: 'AUD', name: 'Австралийский доллар', short: 'австр. доллар', rateUnit: 'австр. доллара', flag: 'au' },
        { code: 'KRW', name: 'Южнокорейская вона',   short: 'вона',          rateUnit: 'воны',          flag: 'kr' },
        { code: 'INR', name: 'Индийская рупия',      short: 'рупия',         rateUnit: 'рупии',         flag: 'in' },
        { code: 'BRL', name: 'Бразильский реал',     short: 'реал',          rateUnit: 'реала',         flag: 'br' },
        { code: 'AED', name: 'Дирхам ОАЭ',           short: 'дирхам',        rateUnit: 'дирхама',       flag: 'ae' },
        { code: 'GEL', name: 'Грузинский лари',      short: 'лари',          rateUnit: 'лари',          flag: 'ge' },
        { code: 'UZS', name: 'Узбекский сум',        short: 'сум',           rateUnit: 'сума',          flag: 'uz' }
    ];

    const ALL_CODES     = CURRENCIES_LIST.map(c => c.code);
    const NON_RUB_CODES = ALL_CODES.filter(c => c !== 'RUB');

    const CUR_INFO = Object.create(null);
    for (let i = 0; i < CURRENCIES_LIST.length; i++) {
        CUR_INFO[CURRENCIES_LIST[i].code] = CURRENCIES_LIST[i];
    }

    // Резервные курсы за 1 RUB (на случай офлайн-старта)
    const DEFAULT_RATES = {
        UAH: 0.45,  KZT: 5.30,  USD: 0.011, EUR: 0.010, BYN: 0.036,
        TRY: 0.38,  GBP: 0.0086, CNY: 0.079, JPY: 1.65,  PLN: 0.044,
        RSD: 1.17,  CAD: 0.015, AUD: 0.017, KRW: 15.2,  INR: 0.93,
        BRL: 0.064, AED: 0.040, GEL: 0.030, UZS: 140.0
    };

    const DEFAULT_STORE_MAP = { RUB: true, UAH: true, KZT: true };
    const DEFAULT_CONV_MAP  = { RUB: true, UAH: true, KZT: true, USD: true };
    const DEFAULT_OPACITY   = 60;

    const RATE_SOURCES = [
        {
            url: 'https://open.er-api.com/v6/latest/RUB',
            pick(j) {
                if (!j || !j.rates) return null;
                const out = {};
                for (let i = 0; i < NON_RUB_CODES.length; i++) {
                    const c = NON_RUB_CODES[i];
                    if (j.rates[c] != null) out[c] = j.rates[c];
                }
                return out;
            }
        },
        {
            url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/rub.min.json',
            pick(j) {
                if (!j || !j.rub) return null;
                const out = {};
                for (let i = 0; i < NON_RUB_CODES.length; i++) {
                    const c = NON_RUB_CODES[i];
                    const v = j.rub[c.toLowerCase()];
                    if (v != null) out[c] = v;
                }
                return out;
            }
        }
    ];

    const CACHE_KEY        = 'se.rates.cache.v5';
    const FAIL_KEY         = 'se.rates.fail.v5';
    const SHOW_KEY         = 'uah2rub.show.v2';
    const ORDER_KEY        = 'se.order.v1';
    const CONV_ORDER_KEY   = 'se.convOrder.v2';
    const WALLET_CACHE_KEY = 'se.wallet.cache.v1';
    const SETTINGS_KEY     = 'se.settings.v4';

    const RUBLE   = '\u20bd'; // ₽
    const HRYVNIA = '\u20b4'; // ₴
    const TENGE   = '\u20b8'; // ₸
    const DOLLAR  = '\u0024'; // $
    const EURO    = '\u20ac'; // €
    const POUND   = '\u00a3'; // £
    const LIRA    = '\u20ba'; // ₺

    const SUFFIX_ONLY_SYMS    = '\\u20bd\\u20b4\\u20b8';
    const PREFIX_CAPABLE_SYMS = '\\u0024\\u20ac\\u00a3\\u20ba';
    const CUR_SYMS_CLASS      = SUFFIX_ONLY_SYMS + PREFIX_CAPABLE_SYMS;
    const HAS_CUR_SYM_RE      = new RegExp('[' + CUR_SYMS_CLASS + ']');
    const STRIP_CUR_SYM_RE    = new RegExp('[' + CUR_SYMS_CLASS + ']', 'g');
    const DISC_PCT_RE         = /^\s*[-−–—]\s*\d{1,3}\s*%\s*$/;
    const HAS_DISC_PCT_RE     = /[-−–—]\s*\d{1,3}\s*%/;
    const TRANSPARENT_GRAD_RE = /,\s*0(?:\.0+)?\s*\)|\/\s*0(?:\.0+)?%?\s*\)|transparent/i;
    const CART_QTY_TEXT_RE    = /^(?:[x×]\s*(\d{1,2})|(\d{1,2})\s*(?:шт\.?|коп\.?|copies|pcs))$/i;
    const WALLET_BODY_RE      = /(?:Текущий баланс кошелька|Баланс кошелька|Current Wallet balance|Поточний баланс гаманця)[^\d\u20bd\u20b4\u20b8$\u20ac\u00a3\u20ba]{0,30}([^\n]{1,32})/i;

    const HSPACE = '[ \\t\\u00a0\\u202f]';
    const NUM_PATTERN =
        '(?:\\d{1,3}(?:' + HSPACE + '\\d{3})+(?:[.,]\\d{1,2})?' +
        '|\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?' +
        '|\\d{1,3}(?:\\.\\d{3})+(?:,\\d{1,2})?' +
        '|\\d+(?:[.,]\\d{1,2})?)';

    const PRICE_RE_GLOBAL = new RegExp(
        '(?<![\\d.,])(' + NUM_PATTERN + ')(?:' +
            HSPACE + '*(?=[' + SUFFIX_ONLY_SYMS + '])' +
            '|' + HSPACE + '+(?=[' + PREFIX_CAPABLE_SYMS + '](?!' + HSPACE + '*\\d))' +
            '|(?=[' + PREFIX_CAPABLE_SYMS + '])' +
        ')([' + CUR_SYMS_CLASS + '])(?:' + HSPACE + '*USD\\b)?' +
        '|(?<![A-Za-z\\d.,])([' + PREFIX_CAPABLE_SYMS + '])' + HSPACE + '*(' + NUM_PATTERN + ')(?![\\d]|(?:[.,]\\d))(?:' + HSPACE + '*USD\\b)?',
        'g'
    );

    const SKIP_TAGS = new Set([
        'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION',
        'SVG', 'MATH', 'TITLE', 'TEMPLATE', 'CANVAS', 'VIDEO', 'AUDIO', 'IFRAME',
        'IMG', 'LINK', 'META', 'BR', 'HR'
    ]);

    const STRIKE_PSEUDOS = ['::before', '::after'];

    const CART_TOTAL_LABELS = new Set([
        'общая стоимость',
        'ориентировочная стоимость',
        'предварительная стоимость',
        'estimated total',
        'загальна вартість',
        'итого'
    ]);

    const CART_REMOVE_LABELS = new Set([
        'удалить', 'remove', 'вилучити', 'видалити', 'entfernen', 'supprimer', 'retirer',
        'eliminar', 'quitar', 'rimuovi', 'usuń', 'remover', 'kaldır', '移除', '删除', '刪除',
        '削除', '제거', 'odebrat', 'odstranit', 'fjern', 'poista', 'ta bort', 'verwijderen',
        'hapus', 'xóa', 'gỡ bỏ', 'ลบ', 'เอาออก', 'αφαίρεση', 'eltávolítás', 'elimină',
        'șterge', 'премахване', 'buang', 'alih keluar'
    ]);

    const CART_ADD_TO_CART_LABELS = new Set([
        'в корзину', 'добавить в корзину', 'add to cart', 'add to your cart',
        'до кошика', 'в кошик', 'додати до кошика', 'додати в кошик', 'in den warenkorb',
        'ajouter au panier', 'añadir al carro', 'agregar al carrito', 'aggiungi al carrello',
        'dodaj do koszyka', 'adicionar ao carrinho', 'sepete ekle', '添加至购物车',
        '加入購物車', 'カートに入れる', '장바구니에 추가'
    ]);

    const WALLET_EXTRACT_SELECTORS = [
        '.accountRow.accountBalance .accountData.price',
        '#header_wallet_balance',
        '.responsive_menu_user_wallet',
        '#account_dropdown a[href*="addfunds"]',
        '#global_header a[href*="store_transactions"]',
        '#global_actions a[href*="store_transactions"]',
        '[role="banner"] a[href*="store_transactions"]'
    ];

    const PANEL_ID              = 'uah2rub-panel';
    const CART_DIFF_ID          = 'uah2rub-cart-diff';
    const CART_SAVINGS_ID       = 'uah2rub-cart-savings';
    const CART_TOTAL_CLS        = 'uah2rub-cart-total';
    const CART_MULTI_CLS        = 'uah2rub-cart-multi';
    const CART_FLOW_CLS         = 'uah2rub-cart-flow';
    const CART_VAL_HOST_CLS     = 'uah2rub-cart-val-host';
    const CART_LABEL_CLS        = 'uah2rub-cart-lbl';
    const CART_PREV_CLS         = 'uah2rub-cart-prev';
    const CART_NEXT_CLS         = 'uah2rub-cart-next';
    const CART_LAST_CLS         = 'uah2rub-cart-last';
    const TOOLTIP_ID            = 'uah2rub-tooltip';
    const MODE_ACTIVE_HTML_CLS  = 'uah2rub-active';
    const MODE_ALL_HTML_CLS     = 'uah2rub-mode-all';
    const HOME_HTML_CLS         = 'uah2rub-home';
    const COMM_APP_HTML_CLS     = 'uah2rub-comm-app';
    const FLAG_CLASS            = 'uah2rub-flag';
    const SEP_CLASS             = 'uah2rub-sep';
    const HOST_CLASS            = 'uah2rub-host';
    const WRAP_CLASS            = 'uah2rub-wrap';
    const ITEM_CLASS            = 'uah2rub-item';
    const ITEM_EMPTY_CLS        = 'uah2rub-item-empty';
    const ALIGN_ORIG_CLS        = 'uah2rub-align-orig';
    const ALIGN_FINAL_CLS       = 'uah2rub-align-final';
    const INLINE_ORIG_CLS       = 'uah2rub-inline-orig';
    const STACK_BLOCK_CLS       = 'uah2rub-stack-block';
    const STACK_PRICES_CLS      = 'uah2rub-stack-prices';
    const STACK_GRID_CLS        = 'uah2rub-stack-grid';
    const STACK_ORIG_CLS        = 'uah2rub-stack-orig';
    const STACK_FINAL_CLS       = 'uah2rub-stack-final';
    const STACK_DISC_CLS        = 'uah2rub-stack-disc';
    const KEEP_H_CLS            = 'uah2rub-keep-h';
    const ORIG_CLASS            = 'uah2rub-orig';
    const NOSTRIKE_CLS          = 'uah2rub-nostrike';
    const NOSTRIKE_BG_CLS       = 'uah2rub-nostrike-bg';
    const STRIKE_CHILD_CLS      = 'uah2rub-strike-child-hidden';
    const ORIG_HIDDEN_CLS       = 'uah2rub-orig-hidden';
    const WALLET_CLS            = 'uah2rub-wallet-price';
    const AF_BADGE_CLS          = 'uah2rub-addfunds-badge';
    const AF_HIDDEN_CLS         = 'uah2rub-af-hidden';

    const CART_DECOR_CLASSES = [
        CART_TOTAL_CLS, CART_MULTI_CLS, CART_FLOW_CLS, CART_VAL_HOST_CLS,
        CART_LABEL_CLS, CART_PREV_CLS, CART_NEXT_CLS, CART_LAST_CLS
    ];
    const CART_DECOR_SELECTOR = '.' + CART_DECOR_CLASSES.join(', .');

    const ALL_STACK_CLASSES = [
        STACK_BLOCK_CLS, STACK_PRICES_CLS, STACK_GRID_CLS,
        STACK_ORIG_CLS, STACK_FINAL_CLS, STACK_DISC_CLS
    ];
    const ALL_STACK_SELECTOR = '.' + ALL_STACK_CLASSES.join(', .');

    const BUNDLE_NO_DISC_SEL =
        '.bundle_package_item .tab_item_discount.no_discount, ' +
        'body.sub .tab_item.tablet_list_item .tab_item_discount.no_discount';

    const HEADER_NON_WALLET_SELECTORS =
        '.header_notification_area, #header_notification_area, #header_notification_link, ' +
        '[id*="notification"], [class*="Notification"], [class*="notification"], ' +
        '#search_suggestion_contents, .search_suggestions, .supernav_content, #store_nav_area';

    const WALLET_SELECTORS =
        '#header_wallet_balance, .responsive_menu_user_wallet, ' +
        '#global_header a[href*="store_transactions"], ' +
        '#global_actions a[href*="store_transactions"], ' +
        '#global_header a[href*="/account"], ' +
        '#global_actions a[href*="/account"], ' +
        '[role="banner"] a[href*="store_transactions"], ' +
        '[role="banner"] a[href*="/account"], ' +
        '[role="banner"] a[href*="/steamaccount/addfunds"], ' +
        '#account_dropdown a[href*="addfunds"], ' +
        '#account_dropdown a[href*="store_transactions"], ' +
        '#account_dropdown a[href*="/account"]';

    const NON_HEADER_CONTENT_SELECTORS =
        '[role="main"], #responsive_page_template_content, .page_content, .addfunds_area_purchase_game, ' +
        '.accountRow, .game_area_purchase_game, .game_area_dlc_section, #search_resultsRows, ' +
        '#searchResultsRows, .market_listing_row, .tab_item';

    const NON_ORIG_FAST_SELECTORS =
        '.discount_final_price, .game_purchase_price, .market_table_value, .market_listing_price, .accountBalance, .no_discount';

    const CART_NON_ITEM_SELECTORS =
        '#global_header, #global_actions, header, [role="banner"], [data-featuretarget="footer"], ' +
        '.related_items_ctn, [class*="carousel"], [class*="Carousel"], [class*="Recommend"], [class*="recommend"]';

    const OWN_CONTAINERS_SELECTOR = '#' + PANEL_ID + ', #' + CART_DIFF_ID + ', #' + CART_SAVINGS_ID + ', #' + TOOLTIP_ID;

    const SYMBOL_TO_CUR = Object.assign(Object.create(null), {
        [RUBLE]: 'RUB',
        [HRYVNIA]: 'UAH',
        [TENGE]: 'KZT',
        [DOLLAR]: 'USD',
        [EURO]: 'EUR',
        [POUND]: 'GBP',
        [LIRA]: 'TRY'
    });
    const CUR_SYMBOL = {
        RUB: RUBLE, UAH: HRYVNIA, KZT: TENGE, USD: DOLLAR,
        EUR: EURO, GBP: POUND, TRY: LIRA
    };

    const FMT_INT  = new Intl.NumberFormat('ru-RU');
    const FMT_DEC  = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const FMT_DEC3 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
    const FMT_DEC4 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
    const FMT_MAX2 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
    const FMT_MAX3 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });
    const FMT_MAX4 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 4 });

    const OBSERVER_OPTS = { childList: true, subtree: true, characterData: true };
    const STEAM_FONT = '"Motiva Sans", Arial, Helvetica, sans-serif';

    /* ================= БЕЗОПАСНОЕ ХРАНИЛИЩЕ ================= */
    function safeGetValue(key, def) {
        try {
            return typeof GM_getValue === 'function' ? GM_getValue(key, def) : def;
        } catch (e) {
            return def;
        }
    }

    function safeSetValue(key, val) {
        try {
            if (typeof GM_setValue === 'function') GM_setValue(key, val);
        } catch (e) {}
    }

    /* ================= СОСТОЯНИЕ ================= */
    let rates = {};
    let show = loadShow();
    let currencyOrder = loadOrder(ORDER_KEY);
    let converterOrder = loadOrder(CONV_ORDER_KEY);
    let settings = loadSettings();

    // Предвычисленные списки активных валют
    let activePriceOrder  = [];
    let activeAlwaysOrder = [];
    let activeBannerOrder = [];

    // WeakMap-кэши без утечек памяти
    const strikeNodeMap  = new WeakMap();
    const stackPairMap   = new WeakMap();
    const keepHBoxMap    = new WeakMap();
    const pairedFinalMap = new WeakMap();
    const tipHostOrigMap = new WeakMap();
    const reactElCache   = new WeakMap();
    const ownMutatedAt   = new WeakMap();

    // IntersectionObserver для скрытых блоков (вкладки, свёрнутые списки, слайдеры)
    const observedHiddenOrigs = new Set();
    const observedHiddenKeepH = new Set();
    let visObserver = null;
    let visAlignTimer = 0;

    // Флаги наличия активных декораций (для O(1)-пропусков без лишних querySelectorAll)
    let hasAlignedOrStacked = false;
    let hasKeepHeightBoxes = false;
    let hasSyncedBundlePlaques = false;

    let menuIds = [];
    let muteDepth = 0;
    let ownMutateSeq = 0;
    let isObserving = false;
    let isFetchingRates = false;
    let rateFetchWaiters = [];
    let pendingSync = false;
    let pendingSyncNeedsScan = false;
    let pendingUiSync = false;
    let pendingCartSync = false;
    let lastCartRenderKey = '';
    let cachedCartTotal = null;
    let alignResizeTimer = 0;

    // SPA-навигация Steam
    let lastPathname = location.pathname;
    let lastRouteKey = location.pathname + location.search;
    let routeTimers = [];
    let spaClickTimers = [];

    // Баланс кошелька для расчёта нехватки/остатка в корзине
    let fetchedWallet = null;
    let walletFetchState = 0; // 0 = idle, 1 = loading, 2 = loaded
    let walletFetchFailedAt = 0;
    let cartCheckTimer = 0;

    // Баннер при наведении на цену со скидкой (режим «Баннер»)
    let tipEl = null;
    let activeTipHost = null;
    let activeOverlay = null;
    let overlayMoveRaf = 0;
    let lastMouseX = 0;
    let lastMouseY = 0;

    // UI Steam Extended
    const menuCategories = [];
    const categoryEls = {};
    let isMenuOpen = false;
    let pickerMode = null; // null | 'store' | 'converter'
    let uiRoot = null;
    let uiTrigger = null;
    let uiPickerTitle = null;
    let uiStatusText = null;
    let uiStatusDot = null;
    let uiRefreshBtn = null;
    let updatePickerUI = null;
    let clearConverterValues = null;

    /* ================= КОНТЕКСТ СТРАНИЦЫ ================= */
    const isHomePage         = () => location.hostname === 'store.steampowered.com' && (location.pathname === '/' || location.pathname === '');
    const isAddFundsPage     = () => location.hostname === 'store.steampowered.com' && location.pathname.startsWith('/steamaccount/addfunds');
    const isAccountPage      = () => location.hostname === 'store.steampowered.com' && location.pathname.startsWith('/account');
    const isCartPage         = () => location.hostname === 'store.steampowered.com' && location.pathname.startsWith('/cart');
    const isMarketPage       = () => location.hostname === 'steamcommunity.com' && location.pathname.startsWith('/market');
    const isCommunityAppPage = () => location.hostname === 'steamcommunity.com' && location.pathname.startsWith('/app/');
    const isBundleOrSubPage  = () => location.hostname === 'store.steampowered.com' && (
        location.pathname.startsWith('/bundle/') ||
        location.pathname.startsWith('/sub/') ||
        !!(document.body && document.body.classList.contains('sub'))
    );

    /* ================= СТИЛИ ================= */
    const ORIG_VIS_SEL        = '.discount_original_price:not(.' + ORIG_HIDDEN_CLS + ')';
    const MODE_ACTIVE_SEL     = 'html.' + MODE_ACTIVE_HTML_CLS;
    const MODE_ALL_SEL        = 'html.' + MODE_ALL_HTML_CLS;
    const HOME_ALL_SEL        = MODE_ALL_SEL + '.' + HOME_HTML_CLS;
    const COMM_APP_ACTIVE_SEL = MODE_ACTIVE_SEL + '.' + COMM_APP_HTML_CLS;
    const BUNDLE_ITEM_SEL     = ':is(.bundle_package_item, body.sub .tab_item.tablet_list_item)';

    const style = document.createElement('style');
    style.textContent =
        /* --- Элементы цен на страницах Steam (нативные цвета, кегли и высоты) --- */
        '.' + ITEM_CLASS + '{white-space:nowrap;font-variant-numeric:tabular-nums;}' +
        '.' + WRAP_CLASS + '{white-space:nowrap;}' +
        '.' + WALLET_CLS + '{white-space:nowrap !important;}' +
        '[data-uah2rub-src]:not(.' + CART_FLOW_CLS + '){white-space:nowrap !important;}' +
        '.' + FLAG_CLASS + '{display:inline-block;width:1.15em;height:.8em;border-radius:1px;' +
        'vertical-align:-.08em;margin-right:.28em;box-shadow:inset 0 0 0 1px rgba(255,255,255,.16);flex-shrink:0;}' +

        /* Растяжение подложек строго по ширине без переноса валют на новые строки */
        MODE_ACTIVE_SEL + ' :is(.discount_prices, .tab_item_discount, .search_discount_block, .col.search_price){' +
        'white-space:nowrap !important;width:auto !important;max-width:none !important;}' +

        /* Центр сообщества (steamcommunity.com/app/...): растяжение плашки цены и адаптивный сдвиг кнопки магазина */
        COMM_APP_ACTIVE_SEL + ' .apphub_StoreInfoHeader:has(.apphub_StorePrice){' +
        'height:auto !important;overflow:visible !important;}' +
        COMM_APP_ACTIVE_SEL + ' .apphub_StoreAppData:has(.apphub_StorePrice){' +
        'display:flex !important;flex-wrap:wrap !important;align-items:center !important;gap:6px 10px !important;' +
        'width:auto !important;max-width:100% !important;height:auto !important;min-height:0 !important;overflow:visible !important;}' +
        COMM_APP_ACTIVE_SEL + ' .apphub_StorePrice{' +
        'display:inline-flex !important;align-items:stretch !important;position:static !important;float:none !important;' +
        'flex:0 0 auto !important;width:auto !important;min-width:0 !important;max-width:100% !important;' +
        'height:auto !important;min-height:32px !important;margin:0 !important;overflow:visible !important;box-sizing:border-box !important;}' +
        COMM_APP_ACTIVE_SEL + ' .apphub_StorePrice:not(:has(.discount_prices)){' +
        'align-items:center !important;padding:0 8px !important;}' +
        COMM_APP_ACTIVE_SEL + ' .apphub_StorePrice > .discount_pct{' +
        'display:inline-flex !important;align-items:center !important;justify-content:center !important;' +
        'position:static !important;float:none !important;flex:0 0 auto !important;width:auto !important;' +
        'height:auto !important;line-height:1 !important;padding:0 6px !important;margin:0 !important;box-sizing:border-box !important;}' +
        COMM_APP_ACTIVE_SEL + ' .apphub_StorePrice > .discount_prices{' +
        'display:inline-flex !important;flex-direction:column !important;align-items:flex-end !important;justify-content:center !important;' +
        'position:static !important;float:none !important;flex:0 0 auto !important;width:auto !important;min-width:0 !important;max-width:none !important;' +
        'height:auto !important;padding:2px 8px !important;margin:0 !important;overflow:visible !important;box-sizing:border-box !important;}' +
        COMM_APP_ACTIVE_SEL + ' .apphub_StorePrice .discount_original_price{' +
        'position:static !important;float:none !important;width:auto !important;max-width:none !important;' +
        'margin:0 !important;padding:0 !important;line-height:1.15 !important;text-align:right !important;white-space:nowrap !important;}' +
        COMM_APP_ACTIVE_SEL + ' .apphub_StorePrice .discount_final_price{' +
        'position:static !important;float:none !important;width:auto !important;max-width:none !important;' +
        'margin:0 !important;padding:0 !important;line-height:1.2 !important;text-align:right !important;white-space:nowrap !important;}' +
        COMM_APP_ACTIVE_SEL + ' .apphub_StoreAppData:has(.apphub_StorePrice) > #app_header_view_store_page_btn, ' +
        COMM_APP_ACTIVE_SEL + ' .apphub_StoreAppData:has(.apphub_StorePrice) > a.btnv6_blue_hoverfade{' +
        'position:static !important;float:none !important;flex:0 0 auto !important;margin:0 !important;white-space:nowrap !important;}' +

        /* Поколоночное выравнивание серых цен над значениями валют в двухстрочных скидках (режим «Всегда») */
        '.' + ALIGN_ORIG_CLS + ' > .' + ITEM_CLASS + ', .' + ALIGN_FINAL_CLS + ' > .' + ITEM_CLASS + '{' +
        'display:inline-block !important;text-align:right !important;box-sizing:border-box !important;}' +
        '.' + ITEM_EMPTY_CLS + '{visibility:hidden !important;pointer-events:none !important;user-select:none !important;}' +

        /* Двухстрочный вывод скидок на главной странице (режим «Всегда»: серая цена над обычной) */
        HOME_ALL_SEL + ' .discount_block_inline:has(' + ORIG_VIS_SEL + '){' +
        'display:inline-flex !important;flex-direction:row !important;align-items:stretch !important;' +
        'height:auto !important;min-height:0 !important;max-height:none !important;line-height:normal !important;' +
        'vertical-align:middle !important;overflow:visible !important;}' +
        HOME_ALL_SEL + ' .discount_block_inline:has(' + ORIG_VIS_SEL + ') > .discount_pct{' +
        'display:inline-flex !important;align-items:center !important;justify-content:center !important;' +
        'height:auto !important;min-height:0 !important;max-height:none !important;align-self:stretch !important;' +
        'float:none !important;line-height:1 !important;padding-top:0 !important;padding-bottom:0 !important;box-sizing:border-box !important;}' +
        HOME_ALL_SEL + ' .discount_block_inline .discount_prices:has(' + ORIG_VIS_SEL + '){' +
        'display:inline-flex !important;flex-direction:column !important;align-items:flex-end !important;' +
        'justify-content:center !important;gap:1px !important;height:auto !important;min-height:0 !important;max-height:none !important;' +
        'line-height:normal !important;padding-top:2px !important;padding-bottom:2px !important;float:none !important;box-sizing:border-box !important;}' +
        HOME_ALL_SEL + ' .discount_block_inline .discount_prices:has(' + ORIG_VIS_SEL + ') .discount_original_price{' +
        'display:block !important;position:static !important;top:auto !important;right:auto !important;left:auto !important;' +
        'bottom:auto !important;float:none !important;margin:0 !important;padding:0 !important;border-right:none !important;' +
        'line-height:1.15 !important;text-align:right !important;white-space:nowrap !important;}' +
        HOME_ALL_SEL + ' .discount_block_inline .discount_prices:has(' + ORIG_VIS_SEL + ') .discount_final_price{' +
        'display:block !important;position:static !important;top:auto !important;right:auto !important;left:auto !important;' +
        'bottom:auto !important;float:none !important;margin:0 !important;padding:0 !important;' +
        'line-height:1.2 !important;text-align:right !important;white-space:nowrap !important;}' +

        /* Принудительный двухстрочный стек для React-карточек и списков на главной странице */
        '.' + STACK_BLOCK_CLS + '{display:inline-flex !important;flex-direction:row !important;align-items:stretch !important;' +
        'height:auto !important;min-height:0 !important;max-height:none !important;line-height:normal !important;' +
        'vertical-align:middle !important;overflow:visible !important;}' +
        '.' + STACK_BLOCK_CLS + ' > :is(.discount_pct, [data-uah2rub-disc="1"], .' + STACK_DISC_CLS + '), ' +
        '.' + STACK_GRID_CLS + ' > .' + STACK_DISC_CLS + '{' +
        'display:inline-flex !important;align-items:center !important;justify-content:center !important;' +
        'height:auto !important;min-height:0 !important;max-height:none !important;align-self:stretch !important;' +
        'float:none !important;line-height:1 !important;padding-top:0 !important;padding-bottom:0 !important;box-sizing:border-box !important;}' +
        '.' + STACK_DISC_CLS + ' > :only-child{' +
        'display:inline-flex !important;align-items:center !important;justify-content:center !important;' +
        'height:100% !important;min-height:0 !important;max-height:none !important;align-self:stretch !important;box-sizing:border-box !important;}' +
        '.' + STACK_PRICES_CLS + '{display:inline-flex !important;flex-direction:column !important;align-items:flex-end !important;' +
        'justify-content:center !important;gap:1px !important;height:auto !important;min-height:0 !important;max-height:none !important;' +
        'line-height:normal !important;padding-top:2px !important;padding-bottom:2px !important;float:none !important;box-sizing:border-box !important;}' +
        '.' + STACK_GRID_CLS + '{display:inline-grid !important;grid-template-columns:auto auto !important;' +
        'grid-template-rows:auto auto !important;column-gap:6px !important;row-gap:1px !important;align-items:center !important;' +
        'height:auto !important;min-height:0 !important;max-height:none !important;line-height:normal !important;}' +
        '.' + STACK_GRID_CLS + ' > .' + STACK_DISC_CLS + '{grid-column:1 !important;grid-row:1 / span 2 !important;}' +
        '.' + STACK_GRID_CLS + ' > .' + STACK_ORIG_CLS + '{grid-column:2 !important;grid-row:1 !important;justify-self:end !important;}' +
        '.' + STACK_GRID_CLS + ' > .' + STACK_FINAL_CLS + '{grid-column:2 !important;grid-row:2 !important;justify-self:end !important;}' +
        ':is(.' + STACK_PRICES_CLS + ', .' + STACK_GRID_CLS + ') .' + STACK_ORIG_CLS + '{' +
        'display:block !important;position:static !important;top:auto !important;right:auto !important;left:auto !important;' +
        'bottom:auto !important;float:none !important;margin:0 !important;padding:0 !important;border-right:none !important;' +
        'line-height:1.15 !important;text-align:right !important;white-space:nowrap !important;}' +
        ':is(.' + STACK_PRICES_CLS + ', .' + STACK_GRID_CLS + ') .' + STACK_FINAL_CLS + '{' +
        'display:block !important;position:static !important;top:auto !important;right:auto !important;left:auto !important;' +
        'bottom:auto !important;float:none !important;margin:0 !important;padding:0 !important;' +
        'line-height:1.2 !important;text-align:right !important;white-space:nowrap !important;}' +

        /* Горизонтальный разделитель для однострочных скидок в режиме «Всегда» (DLC, .discount_block_inline вне главной, React) */
        MODE_ALL_SEL + ' .game_area_dlc_row ' + ORIG_VIS_SEL + ', ' +
        MODE_ALL_SEL + ':not(.' + HOME_HTML_CLS + ') .discount_block_inline ' + ORIG_VIS_SEL + ', ' +
        MODE_ALL_SEL + ' .' + INLINE_ORIG_CLS + ':not(.' + ORIG_HIDDEN_CLS + '){' +
        'margin-right:8px !important;padding-right:8px !important;' +
        'border-right:1px solid rgba(143,152,160,.28) !important;}' +

        /* Сохранение исходной нативной высоты двухстрочной подложки в режимах «Баннер» и «Скрыть» */
        '.' + KEEP_H_CLS + '{display:inline-flex !important;flex-direction:column !important;' +
        'justify-content:center !important;box-sizing:border-box !important;}' +
        '.discount_prices.' + KEEP_H_CLS + '{align-items:flex-end !important;vertical-align:top !important;}' +
        '.' + KEEP_H_CLS + ' .discount_final_price{padding-top:0 !important;margin-top:0 !important;}' +

        /* Чёрная плашка для товаров в наборах (/bundle/, /sub/) во всех 3 режимах отображения цен */
        MODE_ACTIVE_SEL + ' ' + BUNDLE_ITEM_SEL + ' .tab_item_discount .discount_prices:has(.' + ITEM_CLASS + '), ' +
        MODE_ACTIVE_SEL + ' ' + BUNDLE_ITEM_SEL + ':is(.ds_owned, .es_highlighted_owned) .tab_item_discount .discount_prices:has(.' + ITEM_CLASS + '), ' +
        MODE_ACTIVE_SEL + ' .bundle_package_item :is(.ds_owned, .es_highlighted_owned) .tab_item_discount .discount_prices:has(.' + ITEM_CLASS + '){' +
        'background:#000000 !important;}' +
        MODE_ACTIVE_SEL + ' ' + BUNDLE_ITEM_SEL + ' .tab_item_discount.no_discount:has(.' + ITEM_CLASS + '){' +
        'margin-top:var(--se-bundle-mt,21px) !important;display:inline-flex !important;align-items:center !important;}' +
        MODE_ACTIVE_SEL + ' ' + BUNDLE_ITEM_SEL + ' .tab_item_discount.no_discount:has(.discount_prices):has(.' + ITEM_CLASS + '){' +
        'padding:0 !important;}' +
        MODE_ACTIVE_SEL + ' ' + BUNDLE_ITEM_SEL + ' .tab_item_discount.no_discount[data-se-bundle-mr]:has(.' + ITEM_CLASS + '){' +
        'margin-right:var(--se-bundle-mr) !important;}' +
        MODE_ACTIVE_SEL + ' ' + BUNDLE_ITEM_SEL + ' .tab_item_discount.no_discount .discount_prices:has(.' + ITEM_CLASS + '), ' +
        MODE_ACTIVE_SEL + ' ' + BUNDLE_ITEM_SEL + ' .tab_item_discount:not(:has(.discount_prices)):has(.' + ITEM_CLASS + '){' +
        'background:#000000 !important;display:inline-flex !important;align-items:center !important;' +
        'height:var(--se-bundle-h,27px) !important;min-height:var(--se-bundle-h,27px) !important;' +
        'padding:0 var(--se-bundle-pr,5px) 0 var(--se-bundle-pl,5px) !important;box-sizing:border-box !important;}' +
        MODE_ACTIVE_SEL + ' ' + BUNDLE_ITEM_SEL + ' .tab_item_discount.no_discount .discount_final_price{' +
        'padding:0 !important;margin:0 !important;}' +

        /* Флаги 20 валют */
        '.' + FLAG_CLASS + '.ru{background:linear-gradient(180deg,#ffffff 0 33.4%,#0039a6 33.4% 66.7%,#d52b1e 66.7% 100%);}' +
        '.' + FLAG_CLASS + '.ua{background:linear-gradient(180deg,#0057b7 0 50%,#ffd700 50% 100%);}' +
        '.' + FLAG_CLASS + '.kz{background:radial-gradient(circle at 50% 50%,#fec50c 0 30%,#00afca 31% 100%);}' +
        '.' + FLAG_CLASS + '.us{background:linear-gradient(#3c3b6e,#3c3b6e) 0 0/48% 54% no-repeat,repeating-linear-gradient(180deg,#b22234 0 14.3%,#ffffff 14.3% 28.6%);}' +
        '.' + FLAG_CLASS + '.eu{background:radial-gradient(circle at 50% 50%,transparent 0 24%,#ffcc00 25% 39%,#003399 40% 100%),#003399;}' +
        '.' + FLAG_CLASS + '.by{background:linear-gradient(90deg,#ffffff 0 18%,transparent 18%),linear-gradient(180deg,#c8313e 0 66.7%,#4aa657 66.7% 100%);}' +
        '.' + FLAG_CLASS + '.tr{background:radial-gradient(circle at 46% 50%,#e30a17 0 16%,transparent 17%),radial-gradient(circle at 39% 50%,#ffffff 0 24%,#e30a17 25% 100%);}' +
        '.' + FLAG_CLASS + '.gb{background:linear-gradient(90deg,transparent 42%,#c8102e 42% 58%,transparent 58%),linear-gradient(180deg,transparent 40%,#c8102e 40% 60%,transparent 60%),linear-gradient(90deg,transparent 35%,#ffffff 35% 65%,transparent 65%),linear-gradient(180deg,transparent 32%,#ffffff 32% 68%,transparent 68%),#012169;}' +
        '.' + FLAG_CLASS + '.cn{background:radial-gradient(circle at 24% 32%,#ffde00 0 16%,#de2910 17% 100%);}' +
        '.' + FLAG_CLASS + '.jp{background:radial-gradient(circle at 50% 50%,#bc002d 0 30%,#ffffff 31% 100%);}' +
        '.' + FLAG_CLASS + '.pl{background:linear-gradient(180deg,#ffffff 0 50%,#dc143c 50% 100%);}' +
        '.' + FLAG_CLASS + '.rs{background:radial-gradient(circle at 34% 48%,#f0c419 0 11%,#c6363c 12% 18%,transparent 19%),linear-gradient(180deg,#c6363c 0 33.4%,#0c4076 33.4% 66.7%,#ffffff 66.7% 100%);}' +
        '.' + FLAG_CLASS + '.ca{background:radial-gradient(circle at 50% 50%,#ff0000 0 16%,transparent 17%),linear-gradient(90deg,#ff0000 0 26%,#ffffff 26% 74%,#ff0000 74% 100%);}' +
        '.' + FLAG_CLASS + '.au{background:linear-gradient(90deg,transparent 42%,#c8102e 42% 58%,transparent 58%) 0 0/46% 52% no-repeat,linear-gradient(180deg,transparent 38%,#c8102e 38% 62%,transparent 62%) 0 0/46% 52% no-repeat,linear-gradient(#ffffff,#ffffff) 0 0/46% 52% no-repeat,radial-gradient(circle at 76% 62%,#ffffff 0 10%,transparent 11%),#00008b;}' +
        '.' + FLAG_CLASS + '.kr{background:radial-gradient(circle at 50% 50%,#cd2e3a 0 15%,#0047a0 15% 30%,#ffffff 31% 100%);}' +
        '.' + FLAG_CLASS + '.in{background:radial-gradient(circle at 50% 50%,#000080 0 12%,transparent 13%),linear-gradient(180deg,#ff9933 0 33.4%,#ffffff 33.4% 66.7%,#138808 66.7% 100%);}' +
        '.' + FLAG_CLASS + '.br{background:radial-gradient(circle at 50% 50%,#002776 0 19%,#ffdf00 20% 38%,#009c3b 39% 100%);}' +
        '.' + FLAG_CLASS + '.ae{background:linear-gradient(90deg,#ff0000 0 26%,transparent 26%),linear-gradient(180deg,#00732f 0 33.4%,#ffffff 33.4% 66.7%,#000000 66.7% 100%);}' +
        '.' + FLAG_CLASS + '.ge{background:linear-gradient(90deg,transparent 43%,#ff0000 43% 57%,transparent 57%),linear-gradient(180deg,transparent 40%,#ff0000 40% 60%,transparent 60%),#ffffff;}' +
        '.' + FLAG_CLASS + '.uz{background:linear-gradient(180deg,#1eb53a 0 30%,#ce1126 30% 34%,#ffffff 34% 66%,#ce1126 66% 70%,#0099b5 70% 100%);}' +

        /* Пробельный разделитель между валютами и приглушение флагов у серых цен в DLC */
        '.' + SEP_CLASS + '{display:inline-block;width:.68em;flex-shrink:0;white-space:pre;text-align:center;pointer-events:none;}' +
        '.' + ORIG_CLASS + ' .' + SEP_CLASS + '{width:.9em;}' +
        ':is(.game_area_dlc_price, .game_area_dlc_row) .' + ORIG_CLASS + ' .' + SEP_CLASS + '{width:.68em;}' +
        '.' + ORIG_CLASS + ' .' + FLAG_CLASS + '{opacity:.75;}' +

        /* Снятие зачёркивания у всех цен и двойных скидок без изменения шрифта и цвета */
        MODE_ACTIVE_SEL + ' :is([data-uah2rub-src], .' + ITEM_CLASS + ', .' + WRAP_CLASS + ', .discount_original_price, .discount_final_price, .discount_prices, .tab_item_discount, .tab_item_discount :is(.discount_pct, .discount_prices, .discount_original_price, .discount_final_price), .bundle_base_discount, .bundle_base_discount .discount_pct), ' +
        MODE_ACTIVE_SEL + ' :is(s, del, strike):has([data-uah2rub-src]), ' +
        '.' + ORIG_CLASS + ', .' + ORIG_CLASS + ' .' + ITEM_CLASS + ', .' + NOSTRIKE_CLS + ', .' + NOSTRIKE_CLS + ' :is(span, div, s, del, strike){text-decoration:none !important;}' +
        MODE_ACTIVE_SEL + ' :is(.discount_original_price, .bundle_base_discount)::before, ' +
        MODE_ACTIVE_SEL + ' :is(.discount_original_price, .bundle_base_discount)::after, ' +
        '.' + ORIG_CLASS + '::before, .' + ORIG_CLASS + '::after, ' +
        '.' + NOSTRIKE_CLS + '::before, .' + NOSTRIKE_CLS + '::after, ' +
        '.' + NOSTRIKE_CLS + ' :is(span, div)::before, .' + NOSTRIKE_CLS + ' :is(span, div)::after{' +
        'content:none !important;display:none !important;border:none !important;background:none !important;box-shadow:none !important;}' +
        '.' + NOSTRIKE_BG_CLS + '{background-image:none !important;}' +
        '.' + STRIKE_CHILD_CLS + '{display:none !important;}' +
        '.' + ORIG_HIDDEN_CLS + '{display:none !important;}' +

        /* Адаптивный баннер цены без скидки и экономии в стиле Steam / Steam Extended (режим «Баннер») */
        '#' + TOOLTIP_ID + '{position:fixed;z-index:2147483647;pointer-events:none;padding:0;border-radius:3px;overflow:hidden;' +
        'background:linear-gradient(180deg,#1b2838 0%,#171a21 100%);' +
        'border:1px solid #2a475e;box-shadow:0 12px 32px rgba(0,0,0,.85),0 0 0 1px rgba(103,193,245,.14);' +
        'color:#ffffff;font-family:' + STEAM_FONT + ';font-weight:400;font-size:12px;line-height:1.35;' +
        'white-space:nowrap;display:none;flex-direction:column;align-items:stretch;width:max-content;min-width:0;max-width:calc(100vw - 16px);}' +
        '#' + TOOLTIP_ID + ' .sp-tip-top{height:2px;flex-shrink:0;background:linear-gradient(90deg,#417a9b 0%,#67c1f5 100%);}' +
        '#' + TOOLTIP_ID + ' .sp-tip-sec{padding:8px 10px;display:flex;flex-direction:column;gap:5px;}' +
        '#' + TOOLTIP_ID + ' .sp-tip-sub{margin-top:3px;display:flex;flex-direction:column;gap:5px;}' +
        '#' + TOOLTIP_ID + ' .sp-tip-title{font-size:11px;font-weight:500;text-transform:uppercase;' +
        'letter-spacing:.65px;color:#67c1f5;line-height:1.2;}' +
        '#' + TOOLTIP_ID + ' .sp-tip-title-sav{color:#a4d007;}' +
        '#' + TOOLTIP_ID + ' .sp-tip-prices{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:4px .68em;' +
        'padding:5px 9px;border-radius:3px;background:linear-gradient(90deg,#1b4b6b 0%,#13364f 100%);' +
        'border:1px solid #4fa3d9;box-shadow:0 2px 8px rgba(0,0,0,.38),inset 0 1px 0 rgba(103,193,245,.2);' +
        'text-shadow:0 1px 2px rgba(0,0,0,.45);' +
        'color:#ffffff;font-size:14px;font-weight:500;line-height:1.3;font-variant-numeric:tabular-nums;}' +
        '#' + TOOLTIP_ID + ' .sp-tip-prices-sav{background:linear-gradient(90deg,#3c6313 0%,#2c4a0d 100%);' +
        'border-color:#7aa81a;box-shadow:0 2px 8px rgba(0,0,0,.38),inset 0 1px 0 rgba(164,208,7,.18);' +
        'text-shadow:0 1px 2px rgba(0,0,0,.48);}' +
        '#' + TOOLTIP_ID + ' .sp-tip-prices .' + FLAG_CLASS + '{box-shadow:0 0 0 1px rgba(0,0,0,.48);}' +
        '#' + TOOLTIP_ID + ' .sp-tip-prices .' + SEP_CLASS + '{display:none;}' +

        /* Исправление наезда на страницах наборов (/sub/) */
        '.package_totals_row{display:flex !important;flex-direction:row-reverse !important;justify-content:flex-start !important;align-items:baseline !important;gap:10px !important;padding-right:0 !important;}' +
        '.package_totals_row .price{position:static !important;float:none !important;width:auto !important;min-width:0 !important;margin:0 !important;white-space:nowrap !important;text-align:right !important;}' +

        /* Страница пополнения (/steamaccount/addfunds/) и баланс (/account/) — нативный вид и совместимость с Augmented Steam */
        '.accountRow.accountBalance .accountData.price{width:auto !important;white-space:nowrap !important;}' +
        '.' + AF_HIDDEN_CLS + ':not(:has(input)){position:absolute !important;width:1px !important;height:1px !important;padding:0 !important;margin:-1px !important;' +
        'overflow:hidden !important;clip:rect(0,0,0,0) !important;clip-path:inset(50%) !important;white-space:nowrap !important;border:0 !important;pointer-events:none !important;}' +
        ':is(.addfunds_area_purchase_game, .game_purchase_action_bg):has(input) .' + AF_BADGE_CLS + '{display:none !important;}' +
        '.' + AF_BADGE_CLS + '{display:inline-flex;align-items:center;vertical-align:top;padding:0 12px;' +
        'font-size:13px;color:#c5c3c0;height:32px;line-height:32px;white-space:nowrap;}' +
        '.' + AF_BADGE_CLS + ':empty{display:none;}' +

        /* Плашки в корзине (/cart/): значения друг за другом с переносом на новую строку при 3+ валютах и единым пробелом .68em */
        '.' + CART_PREV_CLS + '{margin-bottom:0 !important;}' +
        '.' + CART_NEXT_CLS + '{margin-top:0 !important;}' +
        '.' + CART_LABEL_CLS + '{white-space:nowrap !important;flex-shrink:0 !important;}' +

        '.' + CART_TOTAL_CLS + '{width:100% !important;box-sizing:border-box !important;' +
        'margin:var(--se-cart-gap,' + CART_GAP_PX + 'px) 0 0 !important;' +
        'padding:9px 12px !important;border-radius:3px !important;' +
        'display:flex !important;justify-content:space-between !important;align-items:center !important;' +
        'flex-wrap:wrap !important;gap:5px 12px !important;' +
        'background:linear-gradient(90deg,#1b4b6b 0%,#13364f 100%) !important;' +
        'border:1px solid #4fa3d9 !important;' +
        'box-shadow:0 2px 8px rgba(0,0,0,.38),inset 0 1px 0 rgba(103,193,245,.2) !important;' +
        'text-shadow:0 1px 2px rgba(0,0,0,.45);}' +

        '#' + CART_DIFF_ID + ', #' + CART_SAVINGS_ID + '{width:100%;box-sizing:border-box;' +
        'margin:var(--se-cart-gap,' + CART_GAP_PX + 'px) 0 0;padding:9px 12px;border-radius:3px;' +
        'font-family:' + STEAM_FONT + ';color:#ffffff;' +
        'display:flex;justify-content:space-between;align-items:center;gap:5px 12px;flex-wrap:wrap;}' +

        '.' + CART_LAST_CLS + '{margin-bottom:var(--se-cart-gap,' + CART_GAP_PX + 'px) !important;}' +

        ':is(.' + CART_TOTAL_CLS + ', #' + CART_DIFF_ID + ', #' + CART_SAVINGS_ID + ').' + CART_MULTI_CLS + '{' +
        'flex-direction:column !important;align-items:stretch !important;gap:5px !important;}' +
        '.' + CART_MULTI_CLS + ' .' + CART_LABEL_CLS + '{align-self:flex-start !important;text-align:left !important;}' +
        '.' + CART_MULTI_CLS + ' :is(.' + CART_VAL_HOST_CLS + ', .' + CART_FLOW_CLS + '){' +
        'width:100% !important;margin-left:0 !important;}' +

        '.' + CART_VAL_HOST_CLS + '{display:flex !important;justify-content:flex-end !important;align-items:center !important;' +
        'flex:0 1 auto !important;margin:0 0 0 auto !important;width:auto !important;min-width:0 !important;max-width:100% !important;' +
        'text-align:right !important;white-space:normal !important;}' +
        '.' + CART_FLOW_CLS + '{display:inline-flex !important;flex-wrap:wrap !important;justify-content:flex-end !important;' +
        'align-items:center !important;gap:4px .68em !important;flex:0 1 auto !important;' +
        'margin-left:auto !important;min-width:0 !important;max-width:100% !important;white-space:normal !important;' +
        'font-variant-numeric:tabular-nums;}' +
        '.' + CART_FLOW_CLS + ' .' + SEP_CLASS + '{display:none !important;}' +
        '.' + CART_FLOW_CLS + ' .' + ITEM_CLASS + '{display:inline-flex !important;align-items:center !important;' +
        'white-space:nowrap !important;line-height:1.3 !important;}' +

        '#' + CART_DIFF_ID + '.sp-short{' +
        'background:linear-gradient(90deg,#8a620d 0%,#6b4b08 100%);' +
        'border:1px solid #d4a428;' +
        'box-shadow:0 2px 8px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,218,71,.18);' +
        'text-shadow:0 1px 2px rgba(0,0,0,.55);}' +

        '#' + CART_DIFF_ID + '.sp-ok, #' + CART_SAVINGS_ID + '{' +
        'background:linear-gradient(90deg,#3c6313 0%,#2c4a0d 100%);' +
        'border:1px solid #7aa81a;' +
        'box-shadow:0 2px 8px rgba(0,0,0,.38),inset 0 1px 0 rgba(164,208,7,.18);' +
        'text-shadow:0 1px 2px rgba(0,0,0,.48);}' +

        ':is(.' + CART_TOTAL_CLS + ', #' + CART_DIFF_ID + ', #' + CART_SAVINGS_ID + ') .' + FLAG_CLASS + '{' +
        'box-shadow:0 0 0 1px rgba(0,0,0,.48);}' +
        ':is(#' + CART_DIFF_ID + ', #' + CART_SAVINGS_ID + ') .sp-diff-val{margin-left:auto;text-align:right;font-variant-numeric:tabular-nums;}' +

        /* ================= ПАНЕЛЬ STEAM EXTENDED ================= */
        '#' + PANEL_ID + '{position:fixed;right:16px;bottom:16px;z-index:2147483647;' +
        'font-family:' + STEAM_FONT + ';font-size:12px;font-weight:400;color:#ffffff;line-height:1.35;box-sizing:border-box;}' +
        '#' + PANEL_ID + ' *, #' + PANEL_ID + ' *::before, #' + PANEL_ID + ' *::after{' +
        'box-sizing:border-box;font-family:inherit;font-size:12px;line-height:1.35;}' +
        '#' + PANEL_ID + ' input[type="number"]{-moz-appearance:textfield;}' +
        '#' + PANEL_ID + ' input[type="number"]::-webkit-outer-spin-button,' +
        '#' + PANEL_ID + ' input[type="number"]::-webkit-inner-spin-button{-webkit-appearance:none;margin:0;}' +

        /* Кнопка вызова меню */
        '#' + PANEL_ID + ' .sp-trigger{position:relative;display:inline-flex;align-items:center;justify-content:center;' +
        'width:34px;height:34px;padding:0;border-radius:3px;border:1px solid #2a475e;' +
        'background:linear-gradient(180deg,#2a475e 0%,#1b2838 100%);color:#67c1f5;' +
        'opacity:var(--sp-btn-opacity,.6);cursor:pointer;' +
        'box-shadow:0 4px 12px rgba(0,0,0,.6),inset 0 1px 0 rgba(255,255,255,.08);' +
        'transition:opacity .18s ease,border-color .15s ease,background .15s ease,color .15s ease;user-select:none;}' +
        '#' + PANEL_ID + '.sp-open:not(.sp-preview-op) .sp-trigger,' +
        '#' + PANEL_ID + ' .sp-trigger:hover{' +
        'opacity:1;border-color:#67c1f5;color:#ffffff;' +
        'background:linear-gradient(-60deg,#417a9b 5%,#67c1f5 95%);}' +
        '#' + PANEL_ID + '.sp-preview-op .sp-trigger{opacity:var(--sp-btn-opacity,.6);}' +
        '#' + PANEL_ID + ' .sp-trigger.sp-paused{color:#5f6d7a;border-color:rgba(255,255,255,.12);}' +
        '#' + PANEL_ID + ' .sp-trigger-ico{width:16px;height:16px;display:block;}' +

        /* Основное окно панели и дополнительное окно выбора валют слева */
        '#' + PANEL_ID + ' .sp-drawer, #' + PANEL_ID + ' .sp-picker{' +
        'position:absolute;bottom:42px;max-height:calc(100vh - 72px);' +
        'display:flex;flex-direction:column;border-radius:3px;overflow:hidden;' +
        'background:linear-gradient(180deg,#1b2838 0%,#171a21 100%);' +
        'border:1px solid #2a475e;box-shadow:0 16px 40px rgba(0,0,0,.85);' +
        'opacity:0;pointer-events:none;transition:opacity .15s ease,transform .15s ease;}' +
        '#' + PANEL_ID + ' .sp-drawer{right:0;width:316px;transform:translateY(8px);}' +
        '#' + PANEL_ID + '.sp-open .sp-drawer{opacity:1;transform:translateY(0);pointer-events:auto;}' +
        '#' + PANEL_ID + ' .sp-picker{right:324px;width:262px;transform:translateX(8px);}' +
        '#' + PANEL_ID + '.sp-open.sp-picker-open .sp-picker{opacity:1;transform:translateX(0);pointer-events:auto;}' +

        /* Акцентная линия и шапка */
        '#' + PANEL_ID + ' .sp-top-bar{height:2px;flex-shrink:0;background:linear-gradient(90deg,#417a9b 0%,#67c1f5 100%);}' +
        '#' + PANEL_ID + ' .sp-head{display:flex;align-items:center;justify-content:space-between;flex-shrink:0;' +
        'padding:9px 12px;background:#171a21;border-bottom:1px solid #2a475e;}' +
        '#' + PANEL_ID + ' .sp-head-left{display:flex;align-items:center;gap:8px;}' +
        '#' + PANEL_ID + ' .sp-brand-mark{width:20px;height:20px;border-radius:2px;flex-shrink:0;' +
        'display:inline-flex;align-items:center;justify-content:center;background:rgba(103,193,245,.18);color:#67c1f5;}' +
        '#' + PANEL_ID + ' .sp-brand-mark svg{width:13px;height:13px;}' +
        '#' + PANEL_ID + ' .sp-head-title{font-weight:500;letter-spacing:.6px;text-transform:uppercase;color:#ffffff;}' +
        '#' + PANEL_ID + ' .sp-close{width:22px;height:22px;border:none;border-radius:2px;background:transparent;' +
        'color:#5f6d7a;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:color .12s,background .12s;}' +
        '#' + PANEL_ID + ' .sp-close svg{width:14px;height:14px;}' +
        '#' + PANEL_ID + ' .sp-close:hover{background:rgba(103,193,245,.16);color:#ffffff;}' +

        /* Скроллбары */
        '#' + PANEL_ID + ' .sp-body{flex:1;overflow-y:auto;padding:10px 12px 12px;display:flex;flex-direction:column;gap:11px;}' +
        '#' + PANEL_ID + ' .sp-scroll::-webkit-scrollbar{width:5px;}' +
        '#' + PANEL_ID + ' .sp-scroll::-webkit-scrollbar-button{display:none;height:0;width:0;}' +
        '#' + PANEL_ID + ' .sp-scroll::-webkit-scrollbar-track{background:transparent;}' +
        '#' + PANEL_ID + ' .sp-scroll::-webkit-scrollbar-thumb{background:#2a475e;border-radius:3px;}' +
        '#' + PANEL_ID + ' .sp-scroll::-webkit-scrollbar-thumb:hover{background:#417a9b;}' +

        /* Категории и карточки */
        '#' + PANEL_ID + ' .sp-cat{display:flex;flex-direction:column;gap:5px;}' +
        '#' + PANEL_ID + ' .sp-cat.hidden{display:none;}' +
        '#' + PANEL_ID + ' .sp-cat-title{font-weight:500;text-transform:uppercase;letter-spacing:.7px;color:#67c1f5;margin:0;padding:0 2px;}' +
        '#' + PANEL_ID + ' .sp-card{display:flex;flex-direction:column;border-radius:3px;overflow:hidden;' +
        'background:rgba(23,26,33,.64);border:1px solid #2a475e;}' +
        '#' + PANEL_ID + ' .sp-card > * + *{border-top:1px solid rgba(103,193,245,.1);}' +

        /* Универсальные строки (активные = #ffffff, неактивные = #5f6d7a) */
        '#' + PANEL_ID + ' .sp-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;' +
        'cursor:pointer;transition:background .12s;user-select:none;}' +
        '#' + PANEL_ID + ' .sp-row.hidden{display:none;}' +
        '#' + PANEL_ID + ' .sp-row:hover{background:rgba(103,193,245,.08);}' +
        '#' + PANEL_ID + ' .sp-row-left{display:flex;align-items:center;gap:9px;min-width:0;flex:1;}' +
        '#' + PANEL_ID + ' .sp-row-name{color:#5f6d7a;font-weight:400;transition:color .12s;white-space:nowrap;}' +
        '#' + PANEL_ID + ' .sp-row.on .sp-row-name, #' + PANEL_ID + ' .sp-block-title{color:#ffffff;font-weight:400;}' +

        /* Иконка перетаскивания (единая для «Валюты» и «Конвертер валют») */
        '#' + PANEL_ID + ' .sp-drag{display:inline-flex;align-items:center;justify-content:center;width:12px;height:20px;' +
        'color:#5f6d7a;cursor:grab;flex-shrink:0;border-radius:2px;transition:color .12s,background .12s;touch-action:none;}' +
        '#' + PANEL_ID + ' .sp-drag:hover{color:#ffffff;background:rgba(103,193,245,.12);}' +
        '#' + PANEL_ID + ' .sp-dragging .sp-drag{cursor:grabbing;color:#67c1f5;}' +
        '#' + PANEL_ID + ' .sp-drag svg{width:8px;height:14px;display:block;}' +
        '#' + PANEL_ID + ' .sp-dragging{background:rgba(103,193,245,.16) !important;box-shadow:inset 2px 0 0 #67c1f5;z-index:2;}' +

        /* Список валют с перетаскиванием */
        '#' + PANEL_ID + ' .sp-cur-list{display:flex;flex-direction:column;max-height:175px;overflow-y:auto;}' +
        '#' + PANEL_ID + ' .sp-cur-list.hidden{display:none;}' +
        '#' + PANEL_ID + ' .sp-cur-list > * + *{border-top:1px solid rgba(103,193,245,.1);}' +
        '#' + PANEL_ID + ' .sp-cur-row{position:relative;padding:7px 10px;}' +
        '#' + PANEL_ID + ' .sp-cur-row .' + FLAG_CLASS + '{margin-right:0;}' +
        '#' + PANEL_ID + ' .sp-cur-code{width:28px;display:inline-block;flex-shrink:0;font-weight:400;}' +
        '#' + PANEL_ID + ' .sp-cur-rate{color:#5f6d7a;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;}' +

        /* Квадратные тумблеры */
        '#' + PANEL_ID + ' .sp-switch{position:relative;width:32px;height:18px;border-radius:3px;' +
        'background:#2a3746;border:1px solid rgba(0,0,0,.45);' +
        'box-shadow:inset 0 1px 2px rgba(0,0,0,.45);transition:background .15s,border-color .15s;flex-shrink:0;}' +
        '#' + PANEL_ID + ' .sp-switch::after{content:"";position:absolute;top:2px;left:2px;width:12px;height:12px;' +
        'border-radius:2px;background:#8f98a0;box-shadow:0 1px 2px rgba(0,0,0,.5);transition:transform .15s,background .15s;}' +
        '#' + PANEL_ID + ' .on .sp-switch{background:linear-gradient(-60deg,#417a9b 5%,#67c1f5 95%);border-color:#67c1f5;}' +
        '#' + PANEL_ID + ' .on .sp-switch::after{transform:translateX(14px);background:#ffffff;}' +

        /* Блоки настроек */
        '#' + PANEL_ID + ' .sp-block{display:flex;flex-direction:column;gap:7px;padding:8px 10px;}' +
        '#' + PANEL_ID + ' .sp-block-top{display:flex;align-items:center;justify-content:space-between;gap:8px;}' +
        '#' + PANEL_ID + ' .sp-val-badge{font-variant-numeric:tabular-nums;color:#67c1f5;}' +

        /* Единый стиль кнопок и переключателей (без двойной внешней обводки) */
        '#' + PANEL_ID + ' .sp-seg{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;}' +
        '#' + PANEL_ID + ' .sp-seg.sp-seg-2{grid-template-columns:repeat(2,1fr);}' +
        '#' + PANEL_ID + ' .sp-seg button{display:inline-flex;align-items:center;justify-content:center;width:100%;' +
        'padding:5px 6px;border-radius:3px;border:1px solid #2a475e;background:#121820;color:#5f6d7a;' +
        'font-weight:400;white-space:nowrap;cursor:pointer;user-select:none;' +
        'transition:background .12s,border-color .12s,color .12s;}' +
        '#' + PANEL_ID + ' .sp-seg button:hover{border-color:#67c1f5;background:rgba(103,193,245,.1);color:#ffffff;}' +
        '#' + PANEL_ID + ' .sp-seg button.active{border-color:#67c1f5;background:rgba(103,193,245,.2);color:#ffffff;}' +
        '#' + PANEL_ID + ' .sp-seg button.active:hover{border-color:#67c1f5;background:rgba(103,193,245,.3);color:#ffffff;}' +
        '#' + PANEL_ID + ' .sp-seg button:active{background:rgba(103,193,245,.14);}' +

        /* Переключатели валют для «Всегда» / «Баннер» */
        '#' + PANEL_ID + ' .sp-chk-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;}' +
        '#' + PANEL_ID + ' .sp-chk-grid.hidden{display:none;}' +
        '#' + PANEL_ID + ' .sp-chk-item{display:flex;align-items:center;justify-content:center;gap:6px;padding:5px 6px;' +
        'border-radius:3px;border:1px solid #2a475e;background:#121820;cursor:pointer;user-select:none;' +
        'transition:border-color .12s,background .12s,color .12s;color:#5f6d7a;font-weight:400;}' +
        '#' + PANEL_ID + ' .sp-chk-item.hidden{display:none;}' +
        '#' + PANEL_ID + ' .sp-chk-item:hover{border-color:#67c1f5;background:rgba(103,193,245,.1);color:#ffffff;}' +
        '#' + PANEL_ID + ' .sp-chk-item.checked{border-color:#67c1f5;background:rgba(103,193,245,.2);color:#ffffff;}' +
        '#' + PANEL_ID + ' .sp-chk-item.checked:hover{border-color:#67c1f5;background:rgba(103,193,245,.3);color:#ffffff;}' +
        '#' + PANEL_ID + ' .sp-chk-item:active{background:rgba(103,193,245,.14);}' +
        '#' + PANEL_ID + ' .sp-chk-item .' + FLAG_CLASS + '{margin-right:0;}' +

        /* Ползунок непрозрачности */
        '#' + PANEL_ID + ' .sp-range{-webkit-appearance:none;appearance:none;width:100%;height:4px;margin:4px 0 2px;' +
        'border-radius:2px;outline:none;cursor:pointer;' +
        'background:linear-gradient(90deg,#417a9b 0%,#67c1f5 var(--sp-pct,60%),#2a3746 var(--sp-pct,60%),#2a3746 100%);}' +
        '#' + PANEL_ID + ' .sp-range::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:14px;height:14px;' +
        'border-radius:2px;background:#ffffff;border:1px solid #67c1f5;box-shadow:0 1px 4px rgba(0,0,0,.65);cursor:pointer;transition:transform .12s;}' +
        '#' + PANEL_ID + ' .sp-range::-webkit-slider-thumb:hover{transform:scale(1.1);}' +
        '#' + PANEL_ID + ' .sp-range::-moz-range-thumb{width:14px;height:14px;border-radius:2px;background:#ffffff;' +
        'border:1px solid #67c1f5;box-shadow:0 1px 4px rgba(0,0,0,.65);cursor:pointer;}' +

        /* Автообновление, двойные ряды кнопок и статус обновления */
        '#' + PANEL_ID + ' .sp-auto-right{display:flex;align-items:center;gap:8px;flex-shrink:0;}' +
        '#' + PANEL_ID + ' .sp-inp-box{display:inline-flex;align-items:center;gap:3px;width:54px;height:22px;padding:0 6px;' +
        'border-radius:2px;border:1px solid #2a475e;background:#121820;transition:border-color .14s;}' +
        '#' + PANEL_ID + ' .sp-inp-box:focus-within{border-color:#67c1f5;}' +
        '#' + PANEL_ID + ' .sp-inp-box.disabled{border-color:rgba(42,71,94,.55);pointer-events:none;}' +
        '#' + PANEL_ID + ' .sp-inp-field{width:100%;min-width:0;border:none;background:transparent;' +
        'font-variant-numeric:tabular-nums;color:#ffffff;text-align:right;outline:none;padding:0;transition:color .14s;}' +
        '#' + PANEL_ID + ' .sp-inp-unit{color:#ffffff;flex-shrink:0;user-select:none;transition:color .14s;}' +
        '#' + PANEL_ID + ' .sp-inp-box.disabled .sp-inp-field, #' + PANEL_ID + ' .sp-inp-box.disabled .sp-inp-unit{color:#5f6d7a;}' +

        '#' + PANEL_ID + ' .sp-btn-row{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:7px 10px;}' +
        '#' + PANEL_ID + ' .sp-card-btn{width:100%;padding:5px 6px;border-radius:3px;' +
        'border:1px solid #67c1f5;background:rgba(103,193,245,.2);color:#ffffff;white-space:nowrap;' +
        'font-weight:400;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;' +
        'transition:background .12s,border-color .12s,color .12s,opacity .12s;user-select:none;}' +
        '#' + PANEL_ID + ' .sp-card-btn:hover:not(:disabled), #' + PANEL_ID + ' .sp-card-btn.active:not(:disabled){background:rgba(103,193,245,.3);border-color:#67c1f5;color:#ffffff;}' +
        '#' + PANEL_ID + ' .sp-card-btn:active:not(:disabled){background:rgba(103,193,245,.14);}' +
        '#' + PANEL_ID + ' .sp-card-btn:disabled{border-color:rgba(42,71,94,.55);background:#121820;color:#5f6d7a;cursor:default;}' +
        '#' + PANEL_ID + ' .sp-card-btn.loading{opacity:.65;cursor:wait;}' +

        /* Статус обновления внутри раздела «Валюты» */
        '#' + PANEL_ID + ' .sp-status-row{padding:6px 10px;background:rgba(18,24,32,.55);' +
        'font-variant-numeric:tabular-nums;color:#5f6d7a;display:flex;justify-content:center;align-items:center;gap:7px;user-select:none;}' +
        '#' + PANEL_ID + ' .sp-status-dot{width:6px;height:6px;border-radius:2px;background:#67c1f5;flex-shrink:0;}' +
        '#' + PANEL_ID + ' .sp-status-dot.off{background:#5f6d7a;}' +

        /* Конвертер валют в столбик с калькулятором, перетаскиванием и названиями */
        '#' + PANEL_ID + ' .sp-conv-list{display:flex;flex-direction:column;max-height:198px;overflow-y:auto;}' +
        '#' + PANEL_ID + ' .sp-conv-list.hidden{display:none;}' +
        '#' + PANEL_ID + ' .sp-conv-list > * + *{border-top:1px solid rgba(103,193,245,.1);}' +
        '#' + PANEL_ID + ' .sp-conv-row{position:relative;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;' +
        'cursor:text;transition:background .12s;}' +
        '#' + PANEL_ID + ' .sp-conv-row.hidden{display:none;}' +
        '#' + PANEL_ID + ' .sp-conv-row:hover{background:rgba(103,193,245,.06);}' +
        '#' + PANEL_ID + ' .sp-conv-left{display:flex;align-items:center;gap:7px;min-width:0;flex:1;user-select:none;}' +
        '#' + PANEL_ID + ' .sp-conv-left .' + FLAG_CLASS + '{margin-right:0;}' +
        '#' + PANEL_ID + ' .sp-conv-code{color:#ffffff;font-weight:400;width:28px;flex-shrink:0;}' +
        '#' + PANEL_ID + ' .sp-conv-name{color:#5f6d7a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;}' +
        '#' + PANEL_ID + ' .sp-conv-box{display:inline-flex;align-items:center;width:118px;flex-shrink:0;height:23px;padding:0 7px;' +
        'border-radius:2px;border:1px solid #2a475e;background:#121820;transition:border-color .14s,background .14s;}' +
        '#' + PANEL_ID + ' .sp-conv-row.has-val .sp-conv-box{border-color:rgba(103,193,245,.45);}' +
        '#' + PANEL_ID + ' .sp-conv-box:focus-within{border-color:#67c1f5;background:rgba(103,193,245,.1);}' +
        '#' + PANEL_ID + ' .sp-conv-inp{width:100%;min-width:0;height:100%;border:none;background:transparent;' +
        'font-variant-numeric:tabular-nums;color:#ffffff;text-align:right;outline:none;padding:0;}' +
        '#' + PANEL_ID + ' .sp-conv-inp::placeholder{color:#5f6d7a;}' +

        /* Дополнительное окно слева: выбор из 20 валют с галочками */
        '#' + PANEL_ID + ' .sp-picker-list{flex:1;overflow-y:auto;display:flex;flex-direction:column;}' +
        '#' + PANEL_ID + ' .sp-picker-list > * + *{border-top:1px solid rgba(103,193,245,.08);}' +
        '#' + PANEL_ID + ' .sp-pick-row{display:flex;align-items:center;gap:9px;padding:7px 11px;' +
        'cursor:pointer;transition:background .12s;user-select:none;}' +
        '#' + PANEL_ID + ' .sp-pick-row:hover{background:rgba(103,193,245,.08);}' +
        '#' + PANEL_ID + ' .sp-pick-chk{width:15px;height:15px;border-radius:2px;flex-shrink:0;' +
        'border:1px solid #2a475e;background:#121820;display:inline-flex;align-items:center;justify-content:center;' +
        'transition:background .12s,border-color .12s;}' +
        '#' + PANEL_ID + ' .sp-pick-row.checked .sp-pick-chk{background:#67c1f5;border-color:#67c1f5;color:#171a21;}' +
        '#' + PANEL_ID + ' .sp-pick-chk svg{width:10px;height:10px;stroke-width:3;opacity:0;transform:scale(.75);transition:opacity .12s,transform .12s;}' +
        '#' + PANEL_ID + ' .sp-pick-row.checked .sp-pick-chk svg{opacity:1;transform:scale(1);}' +
        '#' + PANEL_ID + ' .sp-pick-row .' + FLAG_CLASS + '{margin-right:0;}' +
        '#' + PANEL_ID + ' .sp-pick-code{width:28px;flex-shrink:0;color:#5f6d7a;transition:color .12s;}' +
        '#' + PANEL_ID + ' .sp-pick-row.checked .sp-pick-code{color:#ffffff;}' +
        '#' + PANEL_ID + ' .sp-pick-name{color:#5f6d7a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1;}';

    (document.head || document.documentElement).appendChild(style);

    /* ================= ХЕЛПЕРЫ ================= */
    function createSvg(pathD, cls, viewBox = '0 0 24 24') {
        const NS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', viewBox);
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        if (cls) svg.setAttribute('class', cls);
        const paths = Array.isArray(pathD) ? pathD : [pathD];
        for (let i = 0; i < paths.length; i++) {
            const p = document.createElementNS(NS, 'path');
            p.setAttribute('d', paths[i]);
            svg.appendChild(p);
        }
        return svg;
    }

    const ICON_SLIDERS = ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'];
    const ICON_CLOSE   = ['M18 6L6 18', 'M6 6l12 12'];
    const ICON_GRIP    = ['M9 5h.01', 'M9 12h.01', 'M9 19h.01', 'M15 5h.01', 'M15 12h.01', 'M15 19h.01'];
    const ICON_CHECK   = 'M20 6L9 17l-5-5';

    function syncChildrenOrder(container, orderArr, map) {
        if (!container) return;
        let idx = 0;
        for (let i = 0; i < orderArr.length; i++) {
            const el = map[orderArr[i]];
            if (!el) continue;
            if (container.children[idx] !== el) {
                container.insertBefore(el, container.children[idx] || null);
            }
            idx++;
        }
    }

    function fmtRate(v) {
        if (!isFinite(v) || v <= 0) return '—';
        if (v < 0.1) return v.toFixed(5).replace('.', ',');
        if (v < 1) return v.toFixed(4).replace('.', ',');
        if (v < 100) return v.toFixed(3).replace('.', ',');
        return v.toFixed(2).replace('.', ',');
    }

    function formatFullDateTime(ts) {
        const d = new Date(ts);
        const dd = String(d.getDate()).padStart(2, '0');
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const hh = String(d.getHours()).padStart(2, '0');
        const min = String(d.getMinutes()).padStart(2, '0');
        return dd + '.' + mm + '.' + d.getFullYear() + ' в ' + hh + ':' + min;
    }

    /* ================= БЕЗОПАСНЫЙ КАЛЬКУЛЯТОР ВЫРАЖЕНИЙ ================= */
    function evalCalcExpression(raw, allowTrailingOp = false) {
        if (raw == null) return NaN;
        let s = String(raw)
            .replace(/[\s\u00a0\u202f]/g, '')
            .replace(/(\d{1,3}(?:,\d{3})+)(?=\.\d)/g, m => m.replace(/,/g, ''))
            .replace(/(\d{1,3}(?:\.\d{3})+)(?=,\d)/g, m => m.replace(/\./g, ''))
            .replace(/\b\d{1,3}(?:,\d{3}){2,}\b/g, m => m.replace(/,/g, ''))
            .replace(/\b\d{1,3}(?:\.\d{3}){2,}\b/g, m => m.replace(/\./g, ''))
            .replace(/[\u0024\u00a3]([1-9]\d{0,2}),(\d{3})(?!\d)/g, '$1$2')
            .replace(STRIP_CUR_SYM_RE, '')
            .replace(/,/g, '.')
            .replace(/[×xX]/g, '*')
            .replace(/[÷:]/g, '/')
            .replace(/[−–—]/g, '-');

        if (!s || s.length > 120 || !/^[0-9.+\-*/()%]+$/.test(s)) return NaN;

        if (allowTrailingOp) {
            while (s.length > 0 && /[+\-*/(]/.test(s[s.length - 1])) s = s.slice(0, -1);
            if (!s) return NaN;
            let openParens = 0;
            for (let i = 0; i < s.length; i++) {
                if (s[i] === '(') openParens++;
                else if (s[i] === ')') openParens--;
            }
            if (openParens > 20) return NaN;
            while (openParens > 0) { s += ')'; openParens--; }
        }

        let pos = 0;
        let depth = 0;
        const len = s.length;

        function parseExpr() {
            let left = parseTerm();
            if (!isFinite(left.val)) return left;
            while (pos < len && (s[pos] === '+' || s[pos] === '-')) {
                const op = s[pos++];
                const right = parseTerm();
                if (!isFinite(right.val)) return { val: NaN, pct: false };
                const lhs = left.pct ? left.val / 100 : left.val;
                const rhs = right.pct ? lhs * (right.val / 100) : right.val;
                left = { val: op === '+' ? lhs + rhs : lhs - rhs, pct: false };
            }
            return left;
        }

        function parseTerm() {
            let left = parseUnary();
            if (!isFinite(left.val)) return left;
            while (pos < len && (s[pos] === '*' || s[pos] === '/')) {
                const op = s[pos++];
                const right = parseUnary();
                if (!isFinite(right.val)) return { val: NaN, pct: false };
                const rhs = right.pct ? right.val / 100 : right.val;
                if (op === '/' && rhs === 0) return { val: NaN, pct: false };
                const lhs = left.pct ? left.val / 100 : left.val;
                left = { val: op === '*' ? lhs * rhs : lhs / rhs, pct: false };
            }
            return left;
        }

        function parseUnary() {
            if (pos < len && (s[pos] === '+' || s[pos] === '-')) {
                if (++depth > 24) return { val: NaN, pct: false };
                const op = s[pos++];
                const inner = parseUnary();
                depth--;
                return { val: op === '-' ? -inner.val : inner.val, pct: inner.pct };
            }
            return parsePrimary();
        }

        function parsePrimary() {
            if (pos < len && s[pos] === '(') {
                if (++depth > 24) return { val: NaN, pct: false };
                pos++;
                const inner = parseExpr();
                depth--;
                if (pos >= len || s[pos] !== ')') return { val: NaN, pct: false };
                pos++;
                const baseVal = inner.pct ? inner.val / 100 : inner.val;
                let pct = false;
                if (pos < len && s[pos] === '%') { pos++; pct = true; }
                return { val: baseVal, pct };
            }

            const start = pos;
            let hasDot = false;
            while (pos < len) {
                const ch = s[pos];
                if (ch >= '0' && ch <= '9') pos++;
                else if (ch === '.' && !hasDot) { hasDot = true; pos++; }
                else break;
            }
            if (pos === start || (pos === start + 1 && s[start] === '.')) return { val: NaN, pct: false };
            const num = parseFloat(s.slice(start, pos));
            let pct = false;
            if (pos < len && s[pos] === '%') { pos++; pct = true; }
            return { val: num, pct };
        }

        const res = parseExpr();
        if (pos !== len || !isFinite(res.val)) return NaN;
        return res.pct ? res.val / 100 : res.val;
    }

    /* ================= БЕЗОПАСНОЕ УПРАВЛЕНИЕ OBSERVER БЕЗ ПОТЕРИ МУТАЦИЙ И ГОНОК ================= */
    function markOwnMutated(node) {
        if (node) ownMutatedAt.set(node, ownMutateSeq);
    }

    function mutateDom(fn) {
        let pending = null;
        let captureSeq = 0;
        if (muteDepth === 0) {
            captureSeq = ++ownMutateSeq;
            if (isObserving) pending = observer.takeRecords();
        }
        muteDepth++;
        try {
            return fn();
        } finally {
            muteDepth--;
            if (muteDepth === 0 && isObserving) {
                observer.takeRecords();
                if (pending && pending.length) {
                    const seq = captureSeq;
                    Promise.resolve().then(() => {
                        if (isObserving) handleMutations(pending, seq);
                    });
                }
            }
        }
    }

    /* ================= ХРАНИЛИЩЕ НАСТРОЕК И АКТИВНЫЕ СПИСКИ ================= */
    function normalizeAllMap(obj, defaultTrueMap, defaultAllTrue = false) {
        const out = {};
        const hasObj = !!(obj && typeof obj === 'object');
        for (let i = 0; i < ALL_CODES.length; i++) {
            const c = ALL_CODES[i];
            if (hasObj && c in obj) out[c] = obj[c] !== false;
            else out[c] = defaultAllTrue || !!(defaultTrueMap && defaultTrueMap[c]);
        }
        return out;
    }

    function normalizeOrder(arr) {
        const res = [];
        if (Array.isArray(arr)) {
            for (let i = 0; i < arr.length; i++) {
                const c = arr[i];
                if (c in CUR_INFO && !res.includes(c)) res.push(c);
            }
        }
        for (let i = 0; i < ALL_CODES.length; i++) {
            if (!res.includes(ALL_CODES[i])) res.push(ALL_CODES[i]);
        }
        return res;
    }

    function loadShow() { return normalizeAllMap(safeGetValue(SHOW_KEY, null), DEFAULT_STORE_MAP, false); }
    function saveShow() { safeSetValue(SHOW_KEY, show); }
    function loadOrder(key) { return normalizeOrder(safeGetValue(key, ALL_CODES)); }
    function saveOrder(key, orderArr) { safeSetValue(key, orderArr); }

    function loadCachedWallet() {
        const w = safeGetValue(WALLET_CACHE_KEY, null);
        if (!w || typeof w !== 'object') return null;
        const now = Date.now();
        if (typeof w.t !== 'number' || !isFinite(w.t) || w.t > now + 60000 || (now - w.t) >= WALLET_CACHE_TTL_MS) {
            return null;
        }
        const v = Number(w.v);
        return (isFinite(v) && v >= 0 && typeof w.cur === 'string' && w.cur in CUR_INFO) ? { v, cur: w.cur } : null;
    }

    function saveCachedWallet(bal) {
        if (!bal || !isFinite(bal.v) || bal.v < 0 || !(bal.cur in CUR_INFO)) return;
        const prev = loadCachedWallet();
        if (prev && prev.v === bal.v && prev.cur === bal.cur) return;
        safeSetValue(WALLET_CACHE_KEY, { v: bal.v, cur: bal.cur, t: Date.now() });
    }

    function clampHours(v, fallback = 24) {
        if (v === '' || v == null) return fallback;
        const n = Math.round(Number(v));
        if (!isFinite(n)) return fallback;
        if (n < 1) return 1;
        return n > 720 ? 720 : n;
    }

    function clampOpacity(v, fallback = DEFAULT_OPACITY) {
        const n = Math.round(Number(v));
        if (!isFinite(n)) return fallback;
        if (n < 0) return 0;
        return n > 100 ? 100 : n;
    }

    function loadSettings() {
        const raw = safeGetValue(SETTINGS_KEY, null);
        const v = (raw && typeof raw === 'object') ? raw : {};
        return {
            autoUpdateRates: v.autoUpdateRates !== false,
            rateTtlHours: v.rateTtlHours !== undefined ? clampHours(v.rateTtlHours, 24) : 24,
            originalMode: ['all', 'tooltip', 'off'].includes(v.originalMode) ? v.originalMode : 'all',
            priceRounding: v.priceRounding === 'dec' ? 'dec' : 'int',
            storeCurrencies: normalizeAllMap(v.storeCurrencies, DEFAULT_STORE_MAP, false),
            alwaysCurrencies: normalizeAllMap(v.alwaysCurrencies, null, true),
            bannerCurrencies: normalizeAllMap(v.bannerCurrencies, null, true),
            converterCurrencies: normalizeAllMap(v.converterCurrencies, DEFAULT_CONV_MAP, false),
            walletHeader: v.walletHeader !== false,
            cartSavings: v.cartSavings !== false,
            cartHelper: v.cartHelper !== false,
            converterSection: v.converterSection === true,
            autoClearConverter: v.autoClearConverter === true,
            btnOpacity: v.btnOpacity !== undefined ? clampOpacity(v.btnOpacity) : DEFAULT_OPACITY
        };
    }

    function saveSettings() { safeSetValue(SETTINGS_KEY, settings); }
    function getRateTtlMs() { return clampHours(settings.rateTtlHours, 24) * 60 * 60 * 1000; }

    function syncRootModeClass() {
        if (!document.documentElement) return;
        const isActive = activePriceOrder.length > 0;
        const isModeAll = isActive && settings.originalMode === 'all' && activeAlwaysOrder.length > 0;
        document.documentElement.classList.toggle(MODE_ACTIVE_HTML_CLS, isActive);
        document.documentElement.classList.toggle(MODE_ALL_HTML_CLS, isModeAll);
        document.documentElement.classList.toggle(HOME_HTML_CLS, isHomePage());
        document.documentElement.classList.toggle(COMM_APP_HTML_CLS, isCommunityAppPage());
    }

    function syncActiveCurrencyLists() {
        activePriceOrder  = [];
        activeAlwaysOrder = [];
        activeBannerOrder = [];
        const sc = settings.storeCurrencies;
        const ac = settings.alwaysCurrencies;
        const bc = settings.bannerCurrencies;
        for (let i = 0; i < currencyOrder.length; i++) {
            const c = currencyOrder[i];
            if (!sc[c]) continue;
            if (show[c]) activePriceOrder.push(c);
            if (show[c] && ac[c]) activeAlwaysOrder.push(c);
            if (bc[c]) activeBannerOrder.push(c);
        }
        syncRootModeClass();
    }

    function anyShow() { return activePriceOrder.length > 0; }

    function sameAllMap(a, b) {
        for (let i = 0; i < ALL_CODES.length; i++) {
            const c = ALL_CODES[i];
            if (!!a[c] !== !!b[c]) return false;
        }
        return true;
    }
    function sameOrder(a, b) { return a.length === b.length && a.every((v, i) => v === b[i]); }
    function sameRates(a, b) {
        for (let i = 0; i < NON_RUB_CODES.length; i++) {
            if (a[NON_RUB_CODES[i]] !== b[NON_RUB_CODES[i]]) return false;
        }
        return true;
    }

    function sameSettings(a, b) {
        return a.autoUpdateRates === b.autoUpdateRates &&
            a.rateTtlHours === b.rateTtlHours &&
            a.originalMode === b.originalMode &&
            a.priceRounding === b.priceRounding &&
            sameAllMap(a.storeCurrencies, b.storeCurrencies) &&
            sameAllMap(a.alwaysCurrencies, b.alwaysCurrencies) &&
            sameAllMap(a.bannerCurrencies, b.bannerCurrencies) &&
            sameAllMap(a.converterCurrencies, b.converterCurrencies) &&
            a.walletHeader === b.walletHeader &&
            a.cartSavings === b.cartSavings &&
            a.cartHelper === b.cartHelper &&
            a.converterSection === b.converterSection &&
            a.autoClearConverter === b.autoClearConverter &&
            a.btnOpacity === b.btnOpacity;
    }

    function isOnlyUiSettingChange(prev, next) {
        return next.originalMode === prev.originalMode &&
            next.priceRounding === prev.priceRounding &&
            sameAllMap(next.storeCurrencies, prev.storeCurrencies) &&
            sameAllMap(next.alwaysCurrencies, prev.alwaysCurrencies) &&
            next.walletHeader === prev.walletHeader &&
            next.cartSavings === prev.cartSavings &&
            next.cartHelper === prev.cartHelper;
    }

    /* ================= ПАРСИНГ И ФОРМАТИРОВАНИЕ ЦЕН ================= */
    function hasCurrencySymbol(text) {
        return typeof text === 'string' && text.length > 0 && HAS_CUR_SYM_RE.test(text);
    }

    function isDiscountPctText(text) {
        return typeof text === 'string' && text.length >= 3 && text.length <= 16 &&
            text.indexOf('%') !== -1 && DISC_PCT_RE.test(text);
    }

    function getDirectText(el) {
        let out = '';
        for (let n = el.firstChild; n; n = n.nextSibling) {
            if (n.nodeType === 3) out += n.nodeValue;
        }
        return out;
    }

    function resolveDiscountPctTarget(node) {
        const val = node && node.nodeValue;
        if (typeof val !== 'string' || val.length > 20 || val.indexOf('%') === -1) return null;
        const p = node.parentElement;
        if (!p || SKIP_TAGS.has(p.tagName) || p.isContentEditable) return null;
        if (isAriaDiscountLabel(p) || isOwnNode(p) || isInsideOwnContainer(p)) return null;

        if (isDiscountPctText(val)) return { el: p, text: val.trim() };

        const direct = getDirectText(p);
        if (isDiscountPctText(direct)) return { el: p, text: direct.trim() };

        let cur = p;
        for (let i = 0; i < 2 && cur && cur !== document.body; i++, cur = cur.parentElement) {
            if (isOwnNode(cur) || isInsideOwnContainer(cur) || isAriaDiscountLabel(cur)) return null;
            const txt = (cur.textContent || '').trim();
            if (isDiscountPctText(txt)) return { el: cur, text: txt };
            if (txt.length > 16) break;
        }
        return null;
    }

    function normalizeNumberString(str) {
        let clean = str.replace(/[\s\u00a0\u202f]/g, '');
        const lastComma = clean.lastIndexOf(',');
        const lastDot = clean.lastIndexOf('.');

        if (lastComma !== -1 && lastDot !== -1) {
            clean = lastComma > lastDot
                ? clean.replace(/\./g, '').replace(',', '.')
                : clean.replace(/,/g, '');
        } else if (lastComma !== -1) {
            const parts = clean.split(',');
            clean = (parts.length > 2 || (parts[1] && parts[1].length === 3 && !/^0+$/.test(parts[0])))
                ? clean.replace(/,/g, '')
                : clean.replace(',', '.');
        } else if (lastDot !== -1) {
            const parts = clean.split('.');
            if (parts.length > 2 || (parts[1] && parts[1].length === 3 && !/^0+$/.test(parts[0]))) {
                clean = clean.replace(/\./g, '');
            }
        }
        return parseFloat(clean);
    }

    function parseAllPrices(text) {
        const results = [];
        if (typeof text !== 'string' || !text) return results;
        PRICE_RE_GLOBAL.lastIndex = 0;
        let m;
        while ((m = PRICE_RE_GLOBAL.exec(text)) !== null) {
            const before = !m[1];
            const raw = before ? m[4] : m[1];
            const symbol = before ? m[3] : m[2];
            const num = raw.replace(/[\s\u00a0\u202f.,]+$/, '');
            const v = normalizeNumberString(num);
            const cur = SYMBOL_TO_CUR[symbol];
            if (isFinite(v) && cur) {
                let rawMatch = m[0];
                let end = m.index + rawMatch.length;
                if (symbol !== DOLLAR && /\s*USD$/i.test(rawMatch)) {
                    rawMatch = rawMatch.replace(/\s*USD$/i, '');
                    end = m.index + rawMatch.length;
                }
                results.push({ v, num, cur, before, rawMatch, index: m.index, end });
            }
        }
        return results;
    }

    function fmtExactOrInt(v) {
        if (!isFinite(v)) return '';
        const rounded = Math.round(v * 100) / 100;
        return Number.isInteger(rounded) ? FMT_INT.format(rounded) : FMT_DEC.format(rounded);
    }

    function fmtNum(v) {
        if (!isFinite(v)) return '';
        if (v > 0 && v < 0.01) return FMT_DEC.format(0.01);
        if (settings.priceRounding === 'dec') return fmtExactOrInt(v);
        if (v > 0 && (v < 1 || (isMarketPage() && v < 10))) return FMT_DEC.format(v);
        return FMT_INT.format(Math.round(v));
    }

    function fmtConvOutput(v) {
        if (!isFinite(v) || v < 0) return '';
        if (v === 0) return '0';
        const capped = Math.min(v, MAX_CONV_VAL * 100);
        if (capped < 0.001) return FMT_DEC4.format(capped);
        if (capped < 10) {
            const r3 = Math.round(capped * 1000) / 1000;
            return Number.isInteger(r3) ? FMT_INT.format(r3) : FMT_DEC3.format(r3);
        }
        if (capped >= 1000) return FMT_INT.format(Math.round(capped));
        return fmtExactOrInt(capped);
    }

    function fmtConvSource(v) {
        if (!isFinite(v) || v < 0) return '';
        if (v === 0) return '0';
        if (v < 0.001) return FMT_MAX4.format(v);
        if (v < 10) return FMT_MAX3.format(v);
        return FMT_MAX2.format(v);
    }

    /* ================= КОНВЕРТАЦИЯ (БАЗОВАЯ ЕДИНИЦА — 1 RUB) ================= */
    function convert(value, from, to) {
        if (!isFinite(value) || !from || !to) return NaN;
        if (from === to) return value;

        const rub = from === 'RUB'
            ? value
            : (rates[from] > 0 ? value / rates[from] : NaN);
        if (!isFinite(rub)) return NaN;

        if (to === 'RUB') return rub;
        return rates[to] > 0 ? rub * rates[to] : NaN;
    }

    function getDisplayEntries(value, from, list = activePriceOrder) {
        const entries = [];
        if (!isFinite(value) || !from || !list.length) return entries;
        for (let i = 0; i < list.length; i++) {
            const cur = list[i];
            const v = convert(value, from, cur);
            if (isFinite(v)) entries.push({ cur, text: fmtNum(v) });
        }
        return entries;
    }

    /* ================= ДЕТЕКТОРЫ DOM ================= */
    function isAriaDiscountLabel(el) {
        return !!(el && el.nodeType === 1 && el.closest && el.closest('.discount_aria_label'));
    }

    function isDlcPriceEl(el) {
        return !!(el && el.nodeType === 1 && el.closest && el.closest('.game_area_dlc_price, .game_area_dlc_row'));
    }

    function isReactElement(el) {
        let cur = el;
        for (let i = 0; i < 3 && cur && cur !== document.body; i++, cur = cur.parentElement) {
            const cached = reactElCache.get(cur);
            if (cached !== undefined) {
                if (cached) return true;
                continue;
            }
            let found = false;
            const keys = Object.keys(cur);
            for (let j = 0; j < keys.length; j++) {
                const k = keys[j];
                if (k.startsWith('__reactFiber$') || k.startsWith('__reactProps$') || k.startsWith('__reactInternalInstance$')) {
                    found = true;
                    break;
                }
            }
            reactElCache.set(cur, found);
            if (found) return true;
        }
        return false;
    }

    function hasGradientStrike(cs) {
        if (!cs || !cs.backgroundImage || cs.backgroundImage === 'none') return false;
        const bg = cs.backgroundImage;
        return bg.indexOf('gradient(') !== -1 && TRANSPARENT_GRAD_RE.test(bg);
    }

    function hasStrikePseudoOnNode(node) {
        if (!node || node.nodeType !== 1) return false;
        for (let i = 0; i < STRIKE_PSEUDOS.length; i++) {
            try {
                const ps = getComputedStyle(node, STRIKE_PSEUDOS[i]);
                if (!ps || !ps.content || ps.content === 'none' || ps.content === 'normal') continue;

                const hasTransform = ps.transform && ps.transform !== 'none';
                const borderB = parseFloat(ps.borderBottomWidth) || 0;
                const borderT = parseFloat(ps.borderTopWidth) || 0;
                const h = parseFloat(ps.height) || 0;
                const hasBg = (ps.backgroundColor && ps.backgroundColor !== 'rgba(0, 0, 0, 0)') ||
                    (ps.backgroundImage && ps.backgroundImage !== 'none');

                if (
                    hasTransform ||
                    borderB > 0 ||
                    borderT > 0 ||
                    hasGradientStrike(ps) ||
                    (ps.position === 'absolute' && h > 0 && h <= 6 && hasBg)
                ) {
                    return true;
                }
            } catch (e) {}
        }
        return false;
    }

    function findDiscountStrikeInfo(el, trimmedText) {
        const strikeNodes = [];
        const bgNodes = [];
        const childNodes = [];
        let cur = el;
        for (let i = 0; i < 3 && cur && cur !== document.body; i++, cur = cur.parentElement) {
            if ((cur.textContent || '').trim() !== trimmedText) break;
            try {
                const cs = getComputedStyle(cur);
                const hasLineThrough = !!(cs && cs.textDecorationLine && cs.textDecorationLine.indexOf('line-through') !== -1);
                if (hasLineThrough || hasStrikePseudoOnNode(cur)) strikeNodes.push(cur);
                if (hasGradientStrike(cs)) bgNodes.push(cur);

                for (let k = 0; k < cur.children.length; k++) {
                    const ch = cur.children[k];
                    if (isOwnNode(ch)) continue;
                    const tag = (ch.tagName || '').toUpperCase();
                    if (tag === 'SVG') {
                        childNodes.push(ch);
                        continue;
                    }
                    if ((ch.textContent || '').trim() !== '') continue;
                    const chCs = getComputedStyle(ch);
                    if (chCs && chCs.position === 'absolute') {
                        const chH = parseFloat(chCs.height) || 0;
                        const chHasTransform = chCs.transform && chCs.transform !== 'none';
                        const chHasBorder = (parseFloat(chCs.borderBottomWidth) || 0) > 0 || (parseFloat(chCs.borderTopWidth) || 0) > 0;
                        const chHasBg = (chCs.backgroundColor && chCs.backgroundColor !== 'rgba(0, 0, 0, 0)') ||
                            (chCs.backgroundImage && chCs.backgroundImage !== 'none');
                        if (chHasTransform || chHasBorder || hasGradientStrike(chCs) || (chH > 0 && chH <= 6 && chHasBg)) {
                            childNodes.push(ch);
                        }
                    }
                }
            } catch (e) {}
        }
        return {
            strikeNodes,
            bgNodes,
            childNodes,
            hasStrike: strikeNodes.length > 0 || bgNodes.length > 0 || childNodes.length > 0
        };
    }

    function applyDiscountStrikeRemovalUnsafe(el, info) {
        el.classList.add(NOSTRIKE_CLS);
        el.dataset.uah2rubDiscNostrike = '1';

        const rawTrim = (el.dataset.uah2rubDiscText || el.textContent || '').trim();
        let wrap = el.parentElement;
        for (let i = 0; i < 2 && wrap && wrap !== document.body; i++, wrap = wrap.parentElement) {
            if (wrap.childElementCount !== 1 || (wrap.textContent || '').trim() !== rawTrim) break;
            wrap.classList.add(NOSTRIKE_CLS);
            wrap.dataset.uah2rubDiscNostrike = '1';
        }
        if (!info) return;
        for (let k = 0; k < info.strikeNodes.length; k++) {
            info.strikeNodes[k].classList.add(NOSTRIKE_CLS);
            info.strikeNodes[k].dataset.uah2rubDiscNostrike = '1';
        }
        for (let k = 0; k < info.bgNodes.length; k++) {
            info.bgNodes[k].classList.add(NOSTRIKE_BG_CLS);
            info.bgNodes[k].dataset.uah2rubDiscNobg = '1';
        }
        for (let k = 0; k < info.childNodes.length; k++) {
            info.childNodes[k].classList.add(STRIKE_CHILD_CLS);
            info.childNodes[k].dataset.uah2rubDiscStrikeChild = '1';
        }
    }

    function recheckDiscountStrikes(force = false) {
        if (!anyShow()) return;
        const discs = document.querySelectorAll('[data-uah2rub-disc="1"]');
        if (!discs.length) return;
        const toMark = [];
        const toApply = [];
        for (let i = 0; i < discs.length; i++) {
            const el = discs[i];
            if (!el.isConnected || isInsideOwnContainer(el) || el.dataset.uah2rubDiscNostrike === '1') continue;
            if (!force && el.dataset.uah2rubDiscChecked === '1') continue;
            const rawTrim = (el.dataset.uah2rubDiscText || el.textContent || '').trim();
            if (!rawTrim) continue;
            const info = findDiscountStrikeInfo(el, rawTrim);
            if (info.hasStrike || el.closest('.bundle_base_discount')) toApply.push({ el, info });
            else toMark.push(el);
        }
        if (!toApply.length && !toMark.length) return;
        mutateDom(() => {
            for (let i = 0; i < toMark.length; i++) {
                toMark[i].dataset.uah2rubDiscChecked = '1';
            }
            for (let i = 0; i < toApply.length; i++) {
                const { el, info } = toApply[i];
                el.dataset.uah2rubDiscChecked = '1';
                applyDiscountStrikeRemovalUnsafe(el, info);
            }
        });
    }

    function isUpperPriceInDiscountStack(el) {
        let container = el.parentElement;
        for (let level = 0; level < 3 && container; level++, container = container.parentElement) {
            if (container.childElementCount > 6) break;
            const txt = container.textContent || '';
            if (txt.length > 140 || txt.indexOf('%') === -1 || !HAS_DISC_PCT_RE.test(txt)) continue;

            const priceNodes = [];
            const candidates = container.querySelectorAll('*');
            for (let i = 0; i < candidates.length; i++) {
                const c = candidates[i];
                if (isAriaDiscountLabel(c)) continue;
                if ((c.childElementCount === 0 && hasCurrencySymbol(c.textContent)) || (c.dataset && c.dataset.uah2rubSrc)) {
                    priceNodes.push(c);
                }
            }

            if (priceNodes.length >= 2) {
                try {
                    const elRect = getPriceContentRect(el);
                    if (elRect.height === 0) continue;
                    for (let i = 0; i < priceNodes.length; i++) {
                        if (priceNodes[i] === el) continue;
                        const otherRect = getPriceContentRect(priceNodes[i]);
                        if (otherRect.height > 0 && isStackedPairRects(elRect, otherRect)) return true;
                    }
                } catch (e) {}
            }
        }
        return false;
    }

    function getOriginalPriceInfo(el) {
        if (!el || el.nodeType !== 1) return { isOrig: false, strikeNode: null };
        if (el.dataset) {
            if (el.dataset.uah2rubOrig === '1') {
                return {
                    isOrig: true,
                    strikeNode: strikeNodeMap.get(el) || el.closest('.discount_original_price, s, del, strike')
                };
            }
            if (el.dataset.uah2rubOrig === '0') return { isOrig: false, strikeNode: null };
        }

        const directOrig = el.closest('.discount_original_price');
        if (directOrig) return { isOrig: true, strikeNode: directOrig };
        if (el.closest(NON_ORIG_FAST_SELECTORS)) return { isOrig: false, strikeNode: null };

        const strikeOrig = el.closest('s, del, strike');
        if (strikeOrig) return { isOrig: true, strikeNode: strikeOrig };

        try {
            const elText = (el.textContent || '').trim();
            let cur = el;
            for (let i = 0; i < 3 && cur && cur !== document.body; i++, cur = cur.parentElement) {
                if (i > 0 && (cur.textContent || '').trim() !== elText) break;
                const cs = getComputedStyle(cur);
                if (cs && cs.textDecorationLine && cs.textDecorationLine.indexOf('line-through') !== -1) {
                    return { isOrig: true, strikeNode: cur };
                }
                if (cs && cs.position !== 'static' && hasStrikePseudoOnNode(cur)) {
                    return { isOrig: true, strikeNode: cur };
                }
            }
        } catch (e) {}

        if (isUpperPriceInDiscountStack(el)) return { isOrig: true, strikeNode: el };
        return { isOrig: false, strikeNode: null };
    }

    function findDiscountHoverHost(styleTarget, origEl = styleTarget) {
        if (!styleTarget) return null;
        const classic = styleTarget.closest('.discount_block, .tab_item_discount, .apphub_StorePrice') || styleTarget.closest('.discount_prices');
        if (classic) return classic;

        let cur = styleTarget.parentElement;
        let best = null;
        for (let level = 0; level < 4 && cur && cur !== document.body; level++, cur = cur.parentElement) {
            if (cur.querySelector('img')) break;
            if (cur.querySelectorAll('[data-uah2rub-orig="1"]').length > 1) break;
            const txt = cur.textContent || '';
            if (txt.length > 180) break;

            let rect;
            try { rect = cur.getBoundingClientRect(); } catch (e) { break; }
            if (rect.height > 90 || rect.width > 460) break;

            const hasVisibleFinal = !!cur.querySelector('[data-uah2rub-orig="0"]');
            if (hasVisibleFinal) best = cur;
            if (hasVisibleFinal && HAS_DISC_PCT_RE.test(txt)) return cur;
        }
        if (best) return best;

        const pairedFinal = findPairedFinalForOrig(origEl);
        return pairedFinal ? getPriceStyleTarget(pairedFinal) : styleTarget.parentElement;
    }

    function findWalletElement(el) {
        if (!el || el.nodeType !== 1) return null;
        if (el.closest(HEADER_NON_WALLET_SELECTORS)) return null;

        const direct = el.closest(WALLET_SELECTORS);
        if (direct) return direct;
        if (el.closest(NON_HEADER_CONTENT_SELECTORS)) return null;

        const accLink = el.closest('a[href*="/account"], a[href*="store_transactions"], a[href*="/steamaccount/addfunds"]');
        if (!accLink) return null;

        try {
            const rect = accLink.getBoundingClientRect();
            const docTop = rect.top + window.scrollY;
            if (docTop >= 0 && docTop < 130) return accLink;
        } catch (e) {}

        return null;
    }

    /* ================= ВСПОМОГАТЕЛЬНЫЕ DOM-ЭЛЕМЕНТЫ ================= */
    function flagSpan(cls) {
        const s = document.createElement('span');
        s.className = FLAG_CLASS + ' ' + cls;
        return s;
    }

    function sepSpan() {
        const s = document.createElement('span');
        s.className = SEP_CLASS;
        s.textContent = ' ';
        return s;
    }

    function buildEntryNodes(entries, withFlags) {
        const nodes = [];
        for (let i = 0; i < entries.length; i++) {
            if (i > 0) nodes.push(sepSpan());
            const item = document.createElement('span');
            item.className = ITEM_CLASS + (entries[i].empty ? ' ' + ITEM_EMPTY_CLS : '');
            item.dataset.cur = entries[i].cur;
            if (entries[i].empty) {
                item.setAttribute('aria-hidden', 'true');
                item.appendChild(document.createTextNode('\u200b'));
            } else {
                const info = CUR_INFO[entries[i].cur];
                if (withFlags && info) item.appendChild(flagSpan(info.flag));
                item.appendChild(document.createTextNode(entries[i].text));
            }
            nodes.push(item);
        }
        return nodes;
    }

    function isOwnNode(node) {
        if (!node || node.nodeType !== 1) return false;
        if (node.id === PANEL_ID || node.id === CART_DIFF_ID || node.id === CART_SAVINGS_ID || node.id === TOOLTIP_ID) {
            return true;
        }
        const cl = node.classList;
        return !!(cl && (
            cl.contains(FLAG_CLASS) ||
            cl.contains(SEP_CLASS) ||
            cl.contains(HOST_CLASS) ||
            cl.contains(WRAP_CLASS) ||
            cl.contains(ITEM_CLASS) ||
            cl.contains(AF_BADGE_CLS)
        ));
    }

    function isInsideOwnContainer(el) {
        return !!(el && el.nodeType === 1 && el.closest && el.closest(OWN_CONTAINERS_SELECTOR));
    }

    function isProcessed(el) {
        if (!el || !el.dataset) return false;
        if (el.dataset.uah2rubPlain === '1') return true;
        const f = el.firstElementChild;
        return !!(f && isOwnNode(f));
    }

    function isFullPriceElement(el, parsed) {
        return !!(el && el.childElementCount === 0 && el.textContent.trim() === parsed.rawMatch.trim());
    }

    function releaseStrikeNodeUnsafe(el) {
        const strikeNode = strikeNodeMap.get(el);
        if (strikeNode && strikeNode.isConnected) strikeNode.classList.remove(NOSTRIKE_CLS);
        strikeNodeMap.delete(el);
    }

    function releaseKeepHeightUnsafe(el) {
        const box = el ? keepHBoxMap.get(el) : null;
        if (el) keepHBoxMap.delete(el);
        if (!box) return;
        unobserveHiddenKeepH(box);
        if (box.isConnected) {
            box.classList.remove(KEEP_H_CLS);
            box.style.removeProperty('min-height');
        }
    }

    function clearPriceMarkersUnsafe(el) {
        if (!el || !el.dataset) return;
        const styleTarget = getPriceStyleTarget(el);
        for (let i = el.children.length - 1; i >= 0; i--) {
            const ch = el.children[i];
            if (ch.classList.contains(HOST_CLASS)) {
                ch.querySelectorAll('.' + WRAP_CLASS).forEach(w => {
                    releaseStrikeNodeUnsafe(w);
                    releaseKeepHeightUnsafe(w);
                    unobserveHiddenOrig(w);
                    stackPairMap.delete(w);
                    pairedFinalMap.delete(w);
                });
                ch.remove();
            } else if (ch.classList.contains(ITEM_CLASS) || ch.classList.contains(SEP_CLASS)) {
                ch.remove();
            }
        }
        releaseStrikeNodeUnsafe(el);
        releaseKeepHeightUnsafe(el);
        stackPairMap.delete(el);
        pairedFinalMap.delete(el);
        unobserveHiddenOrig(el);

        el.classList.remove(
            ORIG_CLASS, NOSTRIKE_CLS, ORIG_HIDDEN_CLS, WALLET_CLS,
            ALIGN_ORIG_CLS, ALIGN_FINAL_CLS, INLINE_ORIG_CLS, STACK_ORIG_CLS, STACK_FINAL_CLS
        );
        if (styleTarget && styleTarget !== el) {
            unobserveHiddenOrig(styleTarget);
            styleTarget.classList.remove(
                ORIG_CLASS, NOSTRIKE_CLS, ORIG_HIDDEN_CLS, WALLET_CLS,
                ALIGN_ORIG_CLS, ALIGN_FINAL_CLS, INLINE_ORIG_CLS, STACK_ORIG_CLS, STACK_FINAL_CLS
            );
        }
        delete el.dataset.uah2rub;
        delete el.dataset.uah2rubSrc;
        delete el.dataset.uah2rubCur;
        delete el.dataset.uah2rubBefore;
        delete el.dataset.uah2rubPlain;
        delete el.dataset.uah2rubSkip;
        delete el.dataset.uah2rubOrig;
        delete el.dataset.uah2rubOrigTip;
        delete el.dataset.uah2rubWalletPrice;
        delete el.dataset.uah2rubWallet;
        delete el.dataset.uah2rubWalletCur;
        delete el.dataset.uah2rubAfHeading;
        delete el.dataset.uah2rubReactFull;
        delete el.dataset.uah2rubAlignKey;
    }

    /* ================= СОВМЕСТИМОСТЬ СО СТРОКОЙ СВОЕЙ СУММЫ (ADD FUNDS) ================= */
    function cleanupAddFundsCustomRows() {
        if (!isAddFundsPage()) return;
        const inputs = document.querySelectorAll(
            '.addfunds_area_purchase_game input, .game_purchase_action_bg input, #es_custom_funds_amount'
        );
        if (!inputs.length) return;
        mutateDom(() => {
            inputs.forEach(input => {
                const row = input.closest('.addfunds_area_purchase_game, .game_purchase_action_bg') || input.parentElement;
                if (!row) return;
                row.querySelectorAll('.' + AF_BADGE_CLS).forEach(b => b.remove());
                row.querySelectorAll('.' + AF_HIDDEN_CLS).forEach(h => h.classList.remove(AF_HIDDEN_CLS));
            });
        });
    }

    /* ================= СОХРАНЕНИЕ ВЫСОТЫ ПОДЛОЖЕК, ДВУХСТРОЧНЫЕ СКИДКИ НА ГЛАВНОЙ И ВЫРАВНИВАНИЕ КОЛОНОК ================= */
    function getPriceStyleTarget(el) {
        return (el && el.dataset && el.dataset.uah2rubReactFull === '1' && el.parentElement && el.parentElement.parentElement)
            ? el.parentElement.parentElement
            : el;
    }

    function getPriceContentRect(el) {
        let left = Infinity;
        let right = -Infinity;
        let top = Infinity;
        let bottom = -Infinity;
        let found = false;
        for (let i = 0; i < el.children.length; i++) {
            const ch = el.children[i];
            if (!ch.classList.contains(ITEM_CLASS) || ch.classList.contains(ITEM_EMPTY_CLS)) continue;
            const r = ch.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) continue;
            if (r.left < left) left = r.left;
            if (r.right > right) right = r.right;
            if (r.top < top) top = r.top;
            if (r.bottom > bottom) bottom = r.bottom;
            found = true;
        }
        if (found) return { left, right, top, bottom, width: right - left, height: bottom - top };
        return el.getBoundingClientRect();
    }

    function isStackedPairRects(origRect, finalRect) {
        const horizOverlap = Math.min(origRect.right, finalRect.right) - Math.max(origRect.left, finalRect.left);
        if (horizOverlap <= 2) return false;
        const origMidY = (origRect.top + origRect.bottom) / 2;
        const finalMidY = (finalRect.top + finalRect.bottom) / 2;
        return origRect.top + 3 < finalRect.top &&
            origRect.bottom <= finalRect.bottom - 2 &&
            origMidY + 4 < finalMidY &&
            origRect.bottom <= finalRect.top + Math.max(6, origRect.height * 0.55);
    }

    function clearVisObserver() {
        if (visObserver) {
            try { visObserver.disconnect(); } catch (e) {}
        }
        observedHiddenOrigs.clear();
        observedHiddenKeepH.clear();
        if (visAlignTimer) {
            clearTimeout(visAlignTimer);
            visAlignTimer = 0;
        }
    }

    function pruneObservedSet(set) {
        if (!set.size) return;
        for (const el of set) {
            if (!el.isConnected) {
                set.delete(el);
                if (visObserver) {
                    try { visObserver.unobserve(el); } catch (e) {}
                }
            }
        }
    }

    function scheduleVisSync() {
        if (visAlignTimer || !anyShow()) return;
        visAlignTimer = setTimeout(() => {
            visAlignTimer = 0;
            if (settings.originalMode === 'all' && activeAlwaysOrder.length > 0) {
                alignOriginalPriceColumns(false);
            }
            syncKeepHeights();
        }, 50);
    }

    function ensureVisObserver() {
        if (visObserver || typeof IntersectionObserver !== 'function') return visObserver;
        visObserver = new IntersectionObserver(entries => {
            let becameVisible = false;
            for (let i = 0; i < entries.length; i++) {
                const e = entries[i];
                const t = e.target;
                if (!t.isConnected) {
                    visObserver.unobserve(t);
                    observedHiddenOrigs.delete(t);
                    observedHiddenKeepH.delete(t);
                } else if (e.isIntersecting && e.boundingClientRect.width > 4 && e.boundingClientRect.height > 4) {
                    visObserver.unobserve(t);
                    observedHiddenOrigs.delete(t);
                    observedHiddenKeepH.delete(t);
                    becameVisible = true;
                }
            }
            if (becameVisible) scheduleVisSync();
        }, { rootMargin: '250px 100px' });
        return visObserver;
    }

    function observeHiddenOrig(el) {
        if (!el || !el.isConnected || observedHiddenOrigs.has(el)) return;
        const obs = ensureVisObserver();
        if (!obs) return;
        observedHiddenOrigs.add(el);
        obs.observe(el);
    }

    function unobserveHiddenOrig(el) {
        if (!el || !observedHiddenOrigs.has(el)) return;
        observedHiddenOrigs.delete(el);
        if (visObserver && !observedHiddenKeepH.has(el)) {
            try { visObserver.unobserve(el); } catch (e) {}
        }
    }

    function observeHiddenKeepH(el) {
        if (!el || !el.isConnected || observedHiddenKeepH.has(el)) return;
        const obs = ensureVisObserver();
        if (!obs) return;
        observedHiddenKeepH.add(el);
        obs.observe(el);
    }

    function unobserveHiddenKeepH(el) {
        if (!el || !observedHiddenKeepH.has(el)) return;
        observedHiddenKeepH.delete(el);
        if (visObserver && !observedHiddenOrigs.has(el)) {
            try { visObserver.unobserve(el); } catch (e) {}
        }
    }

    function findLowestCommonAncestor(a, b) {
        if (!a || !b) return null;
        const ancestors = new Set();
        let cur = a;
        while (cur && cur !== document.body) {
            ancestors.add(cur);
            cur = cur.parentElement;
        }
        cur = b;
        while (cur && cur !== document.body) {
            if (ancestors.has(cur)) return cur;
            cur = cur.parentElement;
        }
        return null;
    }

    function getDirectChildUnder(root, descendant) {
        let cur = descendant;
        while (cur && cur.parentElement && cur.parentElement !== root) {
            cur = cur.parentElement;
        }
        return (cur && cur.parentElement === root) ? cur : null;
    }

    function registerStackNodes(info, targetSet) {
        if (!info) return;
        if (info.pricesBox) targetSet.add(info.pricesBox);
        if (info.blockEl) targetSet.add(info.blockEl);
        if (info.origNode) targetSet.add(info.origNode);
        if (info.finalNode) targetSet.add(info.finalNode);
        if (info.extraOrig) targetSet.add(info.extraOrig);
        if (info.extraFinal) targetSet.add(info.extraFinal);
        if (info.discNode) targetSet.add(info.discNode);
    }

    function applyStackInfoUnsafe(info) {
        if (!info || !info.pricesBox || !info.pricesBox.isConnected) return;
        hasAlignedOrStacked = true;
        if (info.mode === 'grid') {
            info.pricesBox.classList.add(STACK_GRID_CLS);
        } else {
            info.pricesBox.classList.add(STACK_PRICES_CLS);
            if (info.blockEl && info.blockEl.isConnected) info.blockEl.classList.add(STACK_BLOCK_CLS);
        }
        if (info.discNode && info.discNode.isConnected) info.discNode.classList.add(STACK_DISC_CLS);
        if (info.origNode && info.origNode.isConnected) info.origNode.classList.add(STACK_ORIG_CLS);
        if (info.extraOrig && info.extraOrig.isConnected) info.extraOrig.classList.add(STACK_ORIG_CLS);
        if (info.finalNode && info.finalNode.isConnected) info.finalNode.classList.add(STACK_FINAL_CLS);
        if (info.extraFinal && info.extraFinal.isConnected) info.extraFinal.classList.add(STACK_FINAL_CLS);
    }

    function findStackTargetForPair(origTarget, finalTarget) {
        if (!origTarget || !finalTarget || origTarget === finalTarget) return null;

        // 1. Классический Steam .discount_prices
        const classicPrices = origTarget.closest('.discount_prices');
        if (classicPrices && classicPrices.contains(finalTarget)) {
            const classicBlock = classicPrices.closest('.discount_block') || null;
            let discNode = null;
            if (classicBlock) {
                const pct = classicBlock.querySelector('.discount_pct');
                if (pct && pct.parentElement === classicBlock) discNode = pct;
            }
            return {
                mode: 'flex',
                pricesBox: classicPrices,
                blockEl: classicBlock,
                origNode: origTarget,
                finalNode: finalTarget,
                extraOrig: null,
                extraFinal: null,
                discNode
            };
        }

        // 2. React / нестандартные виджеты на главной странице
        const lca = findLowestCommonAncestor(origTarget, finalTarget);
        if (!lca || lca === document.body || lca.childElementCount > 5 || lca.querySelector('img')) return null;
        if ((lca.textContent || '').length > 160 || lca.querySelectorAll('[data-uah2rub-orig="1"]').length > 1) return null;

        const origChild = getDirectChildUnder(lca, origTarget);
        const finalChild = getDirectChildUnder(lca, finalTarget);
        if (!origChild || !finalChild || origChild === finalChild) return null;

        let discChild = null;
        const discsInLca = lca.querySelectorAll('[data-uah2rub-disc="1"]');
        for (let i = 0; i < discsInLca.length; i++) {
            const d = discsInLca[i];
            if (origChild.contains(d) || finalChild.contains(d)) continue;
            const dc = getDirectChildUnder(lca, d);
            if (dc && dc !== origChild && dc !== finalChild) {
                discChild = dc;
                break;
            }
        }

        if (discChild) {
            return {
                mode: 'grid',
                pricesBox: lca,
                blockEl: null,
                origNode: origChild,
                finalNode: finalChild,
                extraOrig: origTarget !== origChild ? origTarget : null,
                extraFinal: finalTarget !== finalChild ? finalTarget : null,
                discNode: discChild
            };
        }

        let blockEl = null;
        let discNode = null;
        let curBox = lca;
        for (let up = 0; up < 2 && curBox && curBox.parentElement && curBox.parentElement !== document.body; up++) {
            const parent = curBox.parentElement;
            if (parent.childElementCount > 4 || parent.querySelector('img')) break;
            if (parent.querySelectorAll('[data-uah2rub-orig="1"]').length > 1) break;
            const discs = parent.querySelectorAll('[data-uah2rub-disc="1"]');
            for (let i = 0; i < discs.length; i++) {
                const d = discs[i];
                if (curBox.contains(d)) continue;
                const dc = getDirectChildUnder(parent, d);
                if (dc && dc !== curBox) {
                    blockEl = parent;
                    discNode = dc;
                    break;
                }
            }
            if (blockEl) break;
            curBox = parent;
        }

        return {
            mode: 'flex',
            pricesBox: lca,
            blockEl,
            origNode: origChild,
            finalNode: finalChild,
            extraOrig: origTarget !== origChild ? origTarget : null,
            extraFinal: finalTarget !== finalChild ? finalTarget : null,
            discNode
        };
    }

    function findKeepHeightBox(origEl, styleTarget = getPriceStyleTarget(origEl), allowUnmarkedFinal = false) {
        if (!origEl || !styleTarget) return null;
        if (isDlcPriceEl(styleTarget) || styleTarget.closest('.discount_block_inline')) return null;

        const cached = keepHBoxMap.get(origEl);
        if (cached && cached.isConnected) return cached;

        const classicPrices = styleTarget.closest('.discount_prices');
        if (classicPrices) return classicPrices;

        let origRect = null;
        if (!styleTarget.classList.contains(ORIG_HIDDEN_CLS)) {
            try { origRect = getPriceContentRect(origEl); } catch (e) {}
        }

        let cur = styleTarget.parentElement;
        for (let level = 0; level < 3 && cur && cur !== document.body; level++, cur = cur.parentElement) {
            if (cur.childElementCount > 4 || cur.querySelector('img')) break;
            if (cur.querySelectorAll('[data-uah2rub-orig="1"]').length > 1) break;
            const txt = cur.textContent || '';
            if (txt.length > 120 || HAS_DISC_PCT_RE.test(txt)) break;

            let finalCandidate = null;
            const markedFinals = cur.querySelectorAll('[data-uah2rub-orig="0"]');
            for (let i = 0; i < markedFinals.length; i++) {
                const f = markedFinals[i];
                if (!isInsideOwnContainer(f) && f.dataset.uah2rubWalletPrice !== '1') {
                    finalCandidate = f;
                    break;
                }
            }
            if (!finalCandidate && allowUnmarkedFinal) {
                const all = cur.querySelectorAll('*');
                for (let i = 0; i < all.length; i++) {
                    const c = all[i];
                    if (c === origEl || c === styleTarget || styleTarget.contains(c) || c.contains(styleTarget)) continue;
                    if (isAriaDiscountLabel(c) || isOwnNode(c) || isInsideOwnContainer(c)) continue;
                    if (c.childElementCount === 0 && hasCurrencySymbol(c.textContent)) {
                        finalCandidate = c;
                        break;
                    }
                }
            }
            if (!finalCandidate) continue;

            if (origRect && origRect.height > 0) {
                try {
                    const fRect = getPriceContentRect(finalCandidate);
                    if (fRect.height > 0) {
                        return isStackedPairRects(origRect, fRect) ? cur : null;
                    }
                } catch (e) {}
            } else {
                try {
                    const cs = getComputedStyle(cur);
                    if (cs && cs.flexDirection === 'column') return cur;
                } catch (e) {}
            }
        }
        return null;
    }

    function measureKeepHeight(box) {
        if (!box || !box.isConnected) return 0;
        const saved = parseFloat(box.dataset.uah2rubNativeH);
        if (isFinite(saved) && saved >= 18) return Math.round(saved);
        try {
            const h = Math.round(box.getBoundingClientRect().height);
            if (h >= 18) return h;
        } catch (e) {}
        return 0;
    }

    function applyKeepHeightUnsafe(origEl, box, nativeH) {
        if (!box || !box.isConnected) return;
        hasKeepHeightBoxes = true;
        if (origEl) keepHBoxMap.set(origEl, box);
        const h = (isFinite(nativeH) && nativeH >= 18)
            ? Math.round(nativeH)
            : Math.round(parseFloat(box.dataset.uah2rubNativeH) || 0);
        if (h >= 18) {
            box.dataset.uah2rubNativeH = String(h);
            box.style.minHeight = h + 'px';
            unobserveHiddenKeepH(box);
        }
        box.classList.add(KEEP_H_CLS);
    }

    function clearBundlePlaqueVarsUnsafe(el) {
        if (!el) return;
        el.style.removeProperty('--se-bundle-h');
        el.style.removeProperty('--se-bundle-mt');
        el.style.removeProperty('--se-bundle-mr');
        el.style.removeProperty('--se-bundle-pl');
        el.style.removeProperty('--se-bundle-pr');
        delete el.dataset.seBundleMr;
        delete el.dataset.seBundleKey;
        delete el.dataset.seBundleSynced;
        unobserveHiddenKeepH(el);
    }

    function syncBundleNoDiscountPlaques() {
        const active = anyShow() && isBundleOrSubPage();
        if (!active) {
            if (!hasSyncedBundlePlaques) return;
            const stale = document.querySelectorAll('[data-se-bundle-synced="1"]');
            if (stale.length) {
                mutateDom(() => {
                    for (let i = 0; i < stale.length; i++) clearBundlePlaqueVarsUnsafe(stale[i]);
                });
            }
            hasSyncedBundlePlaques = false;
            return;
        }

        const targets = document.querySelectorAll(BUNDLE_NO_DISC_SEL);
        const staleSynced = hasSyncedBundlePlaques ? document.querySelectorAll('[data-se-bundle-synced="1"]') : [];
        if (!targets.length && !staleSynced.length) return;

        const activeSet = new Set();
        const scopeMetrics = new Map();
        const updates = [];
        const toObserve = new Set();

        for (let i = 0; i < targets.length; i++) {
            const discEl = targets[i];
            if (!discEl.isConnected || !discEl.querySelector('.' + ITEM_CLASS)) continue;
            activeSet.add(discEl);

            const row = discEl.closest('.bundle_package_item') || discEl.closest('.tab_item.tablet_list_item');
            let scope = row ? row.parentElement : null;
            if (
                scope &&
                scope !== document.body &&
                scope.querySelectorAll('.bundle_package_item, .tab_item.tablet_list_item').length <= 1 &&
                scope.parentElement &&
                scope.parentElement !== document.body
            ) {
                scope = scope.parentElement;
            }

            let metrics = scope ? scopeMetrics.get(scope) : null;
            if (!metrics) {
                let h = 27;
                let mt = 21;
                let mr = null;
                let pl = 5;
                let pr = 5;
                let hiddenRef = null;

                if (scope) {
                    const refList = scope.querySelectorAll('.tab_item_discount:not(.no_discount) .discount_prices');
                    let foundVisible = false;
                    for (let j = 0; j < refList.length; j++) {
                        const refPrices = refList[j];
                        if (!refPrices.isConnected) continue;
                        let pRect;
                        try { pRect = refPrices.getBoundingClientRect(); } catch (e) { continue; }
                        if (pRect.width <= 4 || pRect.height <= 4) {
                            if (!hiddenRef) hiddenRef = refPrices;
                            continue;
                        }
                        if (pRect.height < 18) continue;

                        foundVisible = true;
                        hiddenRef = null;
                        const refH = Math.round(pRect.height);
                        if (refH >= 18 && refH <= 64) h = refH;

                        const refDisc = refPrices.closest('.tab_item_discount');
                        const refParent = refDisc ? refDisc.parentElement : null;
                        if (refParent) {
                            try {
                                const parentRect = refParent.getBoundingClientRect();
                                if (parentRect.width > 0 && parentRect.height > 0) {
                                    const parentCs = getComputedStyle(refParent);
                                    const padTop = (parseFloat(parentCs.paddingTop) || 0) + (parseFloat(parentCs.borderTopWidth) || 0);
                                    const padRight = (parseFloat(parentCs.paddingRight) || 0) + (parseFloat(parentCs.borderRightWidth) || 0);
                                    const rawMt = Math.round(pRect.top - parentRect.top - padTop);
                                    const rawMr = Math.round(parentRect.right - pRect.right - padRight);
                                    if (rawMt >= 0 && rawMt <= 40) mt = rawMt;
                                    if (rawMr >= 0 && rawMr <= 40) mr = rawMr;
                                }
                            } catch (e) {}
                        }

                        try {
                            const pricesCs = getComputedStyle(refPrices);
                            const refFinal = refPrices.querySelector('.discount_final_price');
                            const finalCs = refFinal ? getComputedStyle(refFinal) : null;
                            const rawPl = Math.round((parseFloat(pricesCs.paddingLeft) || 0) + (finalCs ? (parseFloat(finalCs.paddingLeft) || 0) : 0));
                            const rawPr = Math.round((parseFloat(pricesCs.paddingRight) || 0) + (finalCs ? (parseFloat(finalCs.paddingRight) || 0) : 0));
                            if (rawPl > 0 && rawPl <= 24) pl = rawPl;
                            if (rawPr > 0 && rawPr <= 24) pr = rawPr;
                        } catch (e) {}
                        break;
                    }
                    if (foundVisible) hiddenRef = null;
                }

                metrics = { h, mt, mr, pl, pr, hiddenRef, key: [h, mt, mr === null ? '' : mr, pl, pr].join('|') };
                if (scope) scopeMetrics.set(scope, metrics);
            }

            if (metrics.hiddenRef) toObserve.add(metrics.hiddenRef);
            if (discEl.dataset.seBundleKey !== metrics.key || discEl.dataset.seBundleSynced !== '1') {
                updates.push({ el: discEl, m: metrics });
            }
        }

        const toClear = [];
        for (let i = 0; i < staleSynced.length; i++) {
            if (!activeSet.has(staleSynced[i])) toClear.push(staleSynced[i]);
        }

        if (!updates.length && !toClear.length && !toObserve.size) {
            hasSyncedBundlePlaques = activeSet.size > 0;
            return;
        }

        mutateDom(() => {
            for (let i = 0; i < toClear.length; i++) {
                clearBundlePlaqueVarsUnsafe(toClear[i]);
            }
            for (let i = 0; i < updates.length; i++) {
                const { el, m } = updates[i];
                if (!el.isConnected) continue;
                el.style.setProperty('--se-bundle-h', m.h + 'px');
                el.style.setProperty('--se-bundle-mt', m.mt + 'px');
                el.style.setProperty('--se-bundle-pl', m.pl + 'px');
                el.style.setProperty('--se-bundle-pr', m.pr + 'px');
                if (m.mr !== null) {
                    el.style.setProperty('--se-bundle-mr', m.mr + 'px');
                    el.dataset.seBundleMr = '1';
                } else {
                    el.style.removeProperty('--se-bundle-mr');
                    delete el.dataset.seBundleMr;
                }
                el.dataset.seBundleKey = m.key;
                el.dataset.seBundleSynced = '1';
            }
            for (const refEl of toObserve) {
                observeHiddenKeepH(refEl);
            }
        });
        hasSyncedBundlePlaques = activeSet.size > 0;
    }

    function syncKeepHeights() {
        pruneObservedSet(observedHiddenKeepH);
        const shouldKeep = anyShow() && (
            settings.originalMode === 'tooltip' ||
            settings.originalMode === 'off' ||
            !activeAlwaysOrder.length
        );
        if (!shouldKeep) {
            if (hasKeepHeightBoxes) {
                const stale = document.querySelectorAll('.' + KEEP_H_CLS);
                if (stale.length) {
                    mutateDom(() => {
                        for (let i = 0; i < stale.length; i++) {
                            unobserveHiddenKeepH(stale[i]);
                            stale[i].classList.remove(KEEP_H_CLS);
                            stale[i].style.removeProperty('min-height');
                        }
                    });
                }
                hasKeepHeightBoxes = false;
            }
            syncBundleNoDiscountPlaques();
            return;
        }

        if (!hasKeepHeightBoxes) {
            syncBundleNoDiscountPlaques();
            return;
        }

        const boxes = document.querySelectorAll('.' + KEEP_H_CLS);
        if (!boxes.length) {
            hasKeepHeightBoxes = false;
            syncBundleNoDiscountPlaques();
            return;
        }

        const resolved = [];
        const needReveal = [];
        const toDrop = [];
        for (let i = 0; i < boxes.length; i++) {
            const box = boxes[i];
            if (!box.isConnected) continue;
            const hiddenOrig = box.querySelector('.' + ORIG_HIDDEN_CLS);
            if (!hiddenOrig) {
                toDrop.push(box);
                continue;
            }
            const saved = parseFloat(box.dataset.uah2rubNativeH);
            if (isFinite(saved) && saved >= 18) {
                const px = Math.round(saved);
                if (box.style.minHeight !== px + 'px') resolved.push({ box, h: px });
                continue;
            }
            let h = 0;
            const block = box.closest('.discount_block, .tab_item_discount, .apphub_StorePrice');
            const pct = block && block.querySelector('.discount_pct');
            if (pct) {
                try {
                    const pr = pct.getBoundingClientRect();
                    if (pr.height >= 18) h = Math.round(pr.height);
                } catch (e) {}
            }
            if (h >= 18) {
                resolved.push({ box, h });
                continue;
            }
            try {
                const br = box.getBoundingClientRect();
                if (br.width <= 4 || br.height <= 4) {
                    observeHiddenKeepH(box);
                } else {
                    needReveal.push({ box, hiddenOrig });
                }
            } catch (e) {}
        }

        // Единый батч для скрытых блоков без `.discount_pct` (write → read → write без layout thrashing)
        if (needReveal.length) {
            mutateDom(() => {
                for (let i = 0; i < needReveal.length; i++) {
                    const { box, hiddenOrig } = needReveal[i];
                    box.classList.remove(KEEP_H_CLS);
                    box.style.removeProperty('min-height');
                    hiddenOrig.classList.remove(ORIG_HIDDEN_CLS);
                }
            });
            const measured = new Array(needReveal.length);
            for (let i = 0; i < needReveal.length; i++) {
                let mh = 0;
                try { mh = Math.round(needReveal[i].box.getBoundingClientRect().height); } catch (e) {}
                measured[i] = mh;
            }
            mutateDom(() => {
                for (let i = 0; i < needReveal.length; i++) {
                    const { box, hiddenOrig } = needReveal[i];
                    hiddenOrig.classList.add(ORIG_HIDDEN_CLS);
                    unobserveHiddenKeepH(box);
                    if (measured[i] >= 18) {
                        box.classList.add(KEEP_H_CLS);
                        box.dataset.uah2rubNativeH = String(measured[i]);
                        box.style.minHeight = measured[i] + 'px';
                    } else {
                        delete box.dataset.uah2rubNativeH;
                    }
                }
            });
        }

        if (resolved.length || toDrop.length) {
            mutateDom(() => {
                for (let i = 0; i < resolved.length; i++) {
                    const { box, h } = resolved[i];
                    if (!box.isConnected) continue;
                    unobserveHiddenKeepH(box);
                    box.dataset.uah2rubNativeH = String(h);
                    box.style.minHeight = h + 'px';
                }
                for (let i = 0; i < toDrop.length; i++) {
                    const box = toDrop[i];
                    unobserveHiddenKeepH(box);
                    if (!box.isConnected) continue;
                    box.classList.remove(KEEP_H_CLS);
                    box.style.removeProperty('min-height');
                    delete box.dataset.uah2rubNativeH;
                }
            });
        }
        syncBundleNoDiscountPlaques();
    }

    function resetAlignedElUnsafe(el) {
        if (!el) return;
        if (!el.classList.contains(ALIGN_ORIG_CLS) && !el.classList.contains(ALIGN_FINAL_CLS) && !el.dataset.uah2rubAlignKey) return;
        el.classList.remove(ALIGN_ORIG_CLS, ALIGN_FINAL_CLS);
        delete el.dataset.uah2rubAlignKey;
        for (let i = 0; i < el.children.length; i++) {
            const ch = el.children[i];
            if (ch.classList.contains(ITEM_CLASS)) ch.style.removeProperty('min-width');
            else if (ch.classList.contains(SEP_CLASS)) ch.style.removeProperty('width');
        }
    }

    function findPairedFinalForOrig(origEl) {
        if (!origEl || !origEl.isConnected) return null;
        if (isAriaDiscountLabel(origEl)) return null;

        const cached = pairedFinalMap.get(origEl);
        if (cached && cached.isConnected && cached.dataset.uah2rubOrig === '0' && cached.dataset.uah2rubPlain !== '1') {
            return cached;
        }

        const classicPrices = origEl.closest('.discount_prices');
        if (classicPrices) {
            const finals = classicPrices.querySelectorAll('[data-uah2rub-orig="0"]');
            let match = null;
            for (let i = 0; i < finals.length; i++) {
                const f = finals[i];
                if (isInsideOwnContainer(f) || f.dataset.uah2rubWalletPrice === '1' || f.dataset.uah2rubPlain === '1') continue;
                if (match) return null;
                match = f;
            }
            if (match) pairedFinalMap.set(origEl, match);
            return match;
        }

        const startEl = getPriceStyleTarget(origEl);
        let cur = startEl.parentElement;
        for (let level = 0; level < 4 && cur && cur !== document.body; level++, cur = cur.parentElement) {
            if (cur.querySelector('img')) break;
            if (cur.querySelectorAll('[data-uah2rub-orig="1"]').length > 1) break;

            const finals = cur.querySelectorAll('[data-uah2rub-orig="0"]');
            let match = null;
            let count = 0;
            for (let i = 0; i < finals.length; i++) {
                const f = finals[i];
                if (isInsideOwnContainer(f) || f.dataset.uah2rubWalletPrice === '1' || f.dataset.uah2rubPlain === '1') continue;
                count++;
                if (count > 1) break;
                match = f;
            }
            if (count === 1 && match) {
                pairedFinalMap.set(origEl, match);
                return match;
            }
            if (count > 1) break;
        }
        return null;
    }

    function alignOriginalPriceColumns(force = false) {
        const shouldAlign = settings.originalMode === 'all' && anyShow() && activeAlwaysOrder.length > 0;
        if (!shouldAlign) {
            if (observedHiddenOrigs.size) {
                for (const el of Array.from(observedHiddenOrigs)) unobserveHiddenOrig(el);
            }
            if (!hasAlignedOrStacked) return;
            const staleAlign = document.querySelectorAll('.' + ALIGN_ORIG_CLS + ', .' + ALIGN_FINAL_CLS);
            const staleInline = document.querySelectorAll('.' + INLINE_ORIG_CLS);
            const staleStack = document.querySelectorAll(ALL_STACK_SELECTOR);
            if (staleAlign.length || staleInline.length || staleStack.length) {
                mutateDom(() => {
                    for (let i = 0; i < staleAlign.length; i++) {
                        stackPairMap.delete(staleAlign[i]);
                        pairedFinalMap.delete(staleAlign[i]);
                        resetAlignedElUnsafe(staleAlign[i]);
                    }
                    for (let i = 0; i < staleInline.length; i++) {
                        staleInline[i].classList.remove(INLINE_ORIG_CLS);
                    }
                    for (let i = 0; i < staleStack.length; i++) {
                        staleStack[i].classList.remove(...ALL_STACK_CLASSES);
                    }
                });
            }
            hasAlignedOrStacked = false;
            return;
        }

        pruneObservedSet(observedHiddenOrigs);

        const homePage = isHomePage();
        const origNodes = document.querySelectorAll('[data-uah2rub-orig="1"]');
        const activePairs = new Set();
        const activeInlineEls = new Set();
        const activeStackEls = new Set();
        const dirtyPairs = [];
        const baseKey = activePriceOrder.join(',') + '|' + activeAlwaysOrder.join(',') + '|' + settings.priceRounding + '|' + (homePage ? 'H' : 'P');

        for (let i = 0; i < origNodes.length; i++) {
            const origEl = origNodes[i];
            if (!origEl.isConnected || isInsideOwnContainer(origEl) || origEl.dataset.uah2rubPlain === '1') continue;

            const origStyleTarget = getPriceStyleTarget(origEl);
            if (origStyleTarget.classList.contains(ORIG_HIDDEN_CLS)) continue;
            if (isDlcPriceEl(origStyleTarget) || (!homePage && origStyleTarget.closest('.discount_block_inline'))) continue;

            const finalEl = findPairedFinalForOrig(origEl);
            if (!finalEl) continue;

            const finalStyleTarget = getPriceStyleTarget(finalEl);
            activePairs.add(origEl);
            activePairs.add(finalEl);

            if (homePage) {
                const existingStack = stackPairMap.get(origEl);
                if (existingStack && existingStack.pricesBox && existingStack.pricesBox.isConnected) {
                    registerStackNodes(existingStack, activeStackEls);
                }
            } else {
                stackPairMap.delete(origEl);
            }

            const key = baseKey + '|' + (origEl.dataset.uah2rub || '') + '|' + (finalEl.dataset.uah2rub || '');
            if (!force && origEl.dataset.uah2rubAlignKey === key) {
                if (
                    finalEl.dataset.uah2rubAlignKey === key &&
                    origEl.classList.contains(ALIGN_ORIG_CLS) &&
                    finalEl.classList.contains(ALIGN_FINAL_CLS)
                ) {
                    continue;
                }
                if (!homePage && origStyleTarget.classList.contains(INLINE_ORIG_CLS)) {
                    activePairs.delete(origEl);
                    activePairs.delete(finalEl);
                    activeInlineEls.add(origStyleTarget);
                    continue;
                }
            }
            dirtyPairs.push({ origEl, finalEl, origStyleTarget, finalStyleTarget, key });
        }

        // Шаг A: отфильтровываем скрытые блоки; на главной переводим 1-строчные скидки в 2 строки, на остальных — ставим разделитель
        const stackedDirtyPairs = [];
        const toStack = [];
        const addInlinePairs = [];
        const hiddenKeyResets = [];
        for (let i = 0; i < dirtyPairs.length; i++) {
            const p = dirtyPairs[i];
            let origRect;
            let finalRect;
            try {
                origRect = getPriceContentRect(p.origEl);
                finalRect = getPriceContentRect(p.finalEl);
            } catch (e) {
                continue;
            }
            const origHidden = origRect.width <= 4 || origRect.height <= 4;
            const finalHidden = finalRect.width <= 4 || finalRect.height <= 4;
            if (origHidden || finalHidden) {
                if (force && (p.origEl.dataset.uah2rubAlignKey || p.finalEl.dataset.uah2rubAlignKey)) {
                    hiddenKeyResets.push(p.origEl, p.finalEl);
                }
                if (origHidden) observeHiddenOrig(p.origStyleTarget);
                if (finalHidden) observeHiddenOrig(p.finalStyleTarget);
                continue;
            }

            if (isStackedPairRects(origRect, finalRect)) {
                stackedDirtyPairs.push(p);
                continue;
            }

            const origMidY = (origRect.top + origRect.bottom) / 2;
            const finalMidY = (finalRect.top + finalRect.bottom) / 2;
            const isSideBySide =
                Math.abs(origMidY - finalMidY) <= Math.max(origRect.height, finalRect.height) + 6 &&
                origRect.left < finalRect.left &&
                (finalRect.left - origRect.right) <= 48;

            if (homePage) {
                const prevStack = stackPairMap.get(p.origEl);
                if (prevStack && prevStack.pricesBox && prevStack.pricesBox.isConnected) {
                    stackedDirtyPairs.push(p);
                    continue;
                }
                const isInlineClassic = !!p.origStyleTarget.closest('.discount_block_inline');
                if (isInlineClassic || isSideBySide) {
                    const stackInfo = findStackTargetForPair(p.origStyleTarget, p.finalStyleTarget);
                    if (stackInfo) {
                        stackPairMap.set(p.origEl, stackInfo);
                        registerStackNodes(stackInfo, activeStackEls);
                        toStack.push(stackInfo);
                        stackedDirtyPairs.push(p);
                        continue;
                    }
                }
                activePairs.delete(p.origEl);
                activePairs.delete(p.finalEl);
            } else {
                activePairs.delete(p.origEl);
                activePairs.delete(p.finalEl);
                if (isSideBySide) {
                    activeInlineEls.add(p.origStyleTarget);
                    addInlinePairs.push(p);
                }
            }
        }

        if (hiddenKeyResets.length) {
            for (let i = 0; i < hiddenKeyResets.length; i++) {
                delete hiddenKeyResets[i].dataset.uah2rubAlignKey;
            }
        }

        const staleEls = [];
        const staleInlineEls = [];
        const staleStackEls = [];
        if (hasAlignedOrStacked) {
            document.querySelectorAll('.' + ALIGN_ORIG_CLS + ', .' + ALIGN_FINAL_CLS).forEach(el => {
                if (!activePairs.has(el)) staleEls.push(el);
            });
            document.querySelectorAll('.' + INLINE_ORIG_CLS).forEach(el => {
                if (!activeInlineEls.has(el)) staleInlineEls.push(el);
            });
            document.querySelectorAll(ALL_STACK_SELECTOR).forEach(el => {
                if (!activeStackEls.has(el)) staleStackEls.push(el);
            });
        }

        if (!stackedDirtyPairs.length && !staleEls.length && !staleInlineEls.length && !addInlinePairs.length && !staleStackEls.length && !toStack.length) {
            hasAlignedOrStacked = activePairs.size > 0 || activeInlineEls.size > 0 || activeStackEls.size > 0;
            return;
        }

        // Фаза 1: применяем 2-строчный стек (на главной), чистим устаревшие классы и сбрасываем ширины колонок для чистого замера
        mutateDom(() => {
            for (let i = 0; i < staleEls.length; i++) {
                stackPairMap.delete(staleEls[i]);
                pairedFinalMap.delete(staleEls[i]);
                resetAlignedElUnsafe(staleEls[i]);
            }
            for (let i = 0; i < staleInlineEls.length; i++) {
                staleInlineEls[i].classList.remove(INLINE_ORIG_CLS);
            }
            for (let i = 0; i < addInlinePairs.length; i++) {
                addInlinePairs[i].origStyleTarget.classList.add(INLINE_ORIG_CLS);
                addInlinePairs[i].origEl.dataset.uah2rubAlignKey = addInlinePairs[i].key;
                hasAlignedOrStacked = true;
            }
            for (let i = 0; i < staleStackEls.length; i++) {
                staleStackEls[i].classList.remove(...ALL_STACK_CLASSES);
            }
            for (let i = 0; i < toStack.length; i++) {
                applyStackInfoUnsafe(toStack[i]);
            }
            for (let i = 0; i < stackedDirtyPairs.length; i++) {
                resetAlignedElUnsafe(stackedDirtyPairs[i].origEl);
                resetAlignedElUnsafe(stackedDirtyPairs[i].finalEl);
            }
        });

        if (!stackedDirtyPairs.length) {
            hasAlignedOrStacked = activePairs.size > 0 || activeInlineEls.size > 0 || activeStackEls.size > 0;
            return;
        }

        // Фаза 2: единый проход чтения метрик колонок (уже после перевода в 2 строки на главной)
        const measurements = [];
        for (let i = 0; i < stackedDirtyPairs.length; i++) {
            const { origEl, finalEl, origStyleTarget, finalStyleTarget, key } = stackedDirtyPairs[i];
            let origRect;
            let finalRect;
            try {
                origRect = getPriceContentRect(origEl);
                finalRect = getPriceContentRect(finalEl);
            } catch (e) {
                continue;
            }
            const origHidden = origRect.width <= 4 || origRect.height <= 4;
            const finalHidden = finalRect.width <= 4 || finalRect.height <= 4;
            if (origHidden || finalHidden) {
                if (origHidden) observeHiddenOrig(origStyleTarget);
                if (finalHidden) observeHiddenOrig(finalStyleTarget);
                continue;
            }
            if (!isStackedPairRects(origRect, finalRect)) continue;

            const finalItems = [];
            let sepPx = 0;
            for (let j = 0; j < finalEl.children.length; j++) {
                const ch = finalEl.children[j];
                if (ch.classList.contains(ITEM_CLASS) && ch.dataset.cur) {
                    const w = ch.getBoundingClientRect().width;
                    finalItems.push({ el: ch, cur: ch.dataset.cur, w });
                } else if (!sepPx && ch.classList.contains(SEP_CLASS)) {
                    sepPx = ch.getBoundingClientRect().width;
                }
            }
            if (!finalItems.length) continue;

            const origByCur = Object.create(null);
            let origItemCount = 0;
            for (let j = 0; j < origEl.children.length; j++) {
                const ch = origEl.children[j];
                if (ch.classList.contains(ITEM_CLASS) && ch.dataset.cur) {
                    const isEmpty = ch.classList.contains(ITEM_EMPTY_CLS);
                    const w = isEmpty ? 0 : ch.getBoundingClientRect().width;
                    origByCur[ch.dataset.cur] = {
                        el: ch,
                        text: isEmpty ? '' : (ch.textContent || ''),
                        w,
                        isEmpty
                    };
                    origItemCount++;
                }
            }

            const cols = [];
            let needsRebuildOrig = origItemCount !== finalItems.length;
            for (let j = 0; j < finalItems.length; j++) {
                const fi = finalItems[j];
                const oi = origByCur[fi.cur];
                if (!oi) needsRebuildOrig = true;
                const colW = Math.ceil(Math.max(fi.w, oi ? oi.w : 0));
                cols.push({
                    cur: fi.cur,
                    finalItem: fi.el,
                    origItem: oi ? oi.el : null,
                    origText: oi ? oi.text : '',
                    origEmpty: !oi || oi.isEmpty,
                    colW
                });
            }

            measurements.push({
                origEl,
                finalEl,
                origStyleTarget,
                finalStyleTarget,
                key,
                cols,
                sepPx: sepPx > 0 ? Math.round(sepPx * 100) / 100 : 0,
                needsRebuildOrig
            });
        }

        if (!measurements.length) {
            hasAlignedOrStacked = activePairs.size > 0 || activeInlineEls.size > 0 || activeStackEls.size > 0;
            return;
        }

        // Фаза 3: единый проход записи ширин колонок и отступов
        mutateDom(() => {
            hasAlignedOrStacked = true;
            for (let i = 0; i < measurements.length; i++) {
                const m = measurements[i];
                if (!m.origEl.isConnected || !m.finalEl.isConnected) continue;

                unobserveHiddenOrig(m.origStyleTarget);
                unobserveHiddenOrig(m.finalStyleTarget);

                if (m.needsRebuildOrig) {
                    const entries = m.cols.map(c => ({
                        cur: c.cur,
                        text: c.origText,
                        empty: c.origEmpty
                    }));
                    m.origEl.replaceChildren(...buildEntryNodes(entries, false));
                }

                m.origEl.classList.add(ALIGN_ORIG_CLS);
                m.finalEl.classList.add(ALIGN_FINAL_CLS);
                m.origEl.dataset.uah2rubAlignKey = m.key;
                m.finalEl.dataset.uah2rubAlignKey = m.key;

                const widthByCur = Object.create(null);
                for (let j = 0; j < m.cols.length; j++) {
                    widthByCur[m.cols[j].cur] = m.cols[j].colW + 'px';
                    m.cols[j].finalItem.style.minWidth = widthByCur[m.cols[j].cur];
                }

                const sepCss = m.sepPx > 0 ? m.sepPx + 'px' : '';
                for (let j = 0; j < m.origEl.children.length; j++) {
                    const ch = m.origEl.children[j];
                    if (ch.classList.contains(ITEM_CLASS) && ch.dataset.cur && widthByCur[ch.dataset.cur]) {
                        ch.style.minWidth = widthByCur[ch.dataset.cur];
                    } else if (sepCss && ch.classList.contains(SEP_CLASS)) {
                        ch.style.width = sepCss;
                    }
                }
            }
        });
    }

    function scheduleResizeAlign() {
        if (!anyShow()) return;
        if (alignResizeTimer) clearTimeout(alignResizeTimer);
        alignResizeTimer = setTimeout(() => {
            alignResizeTimer = 0;
            if (settings.originalMode === 'all') alignOriginalPriceColumns(true);
            if (hasKeepHeightBoxes) {
                const boxes = document.querySelectorAll('.' + KEEP_H_CLS);
                if (boxes.length) {
                    mutateDom(() => {
                        for (let i = 0; i < boxes.length; i++) {
                            boxes[i].style.removeProperty('min-height');
                            delete boxes[i].dataset.uah2rubNativeH;
                        }
                    });
                }
            }
            syncKeepHeights();
        }, 250);
    }

    /* ================= БАННЕР ЦЕНЫ БЕЗ СКИДКИ И ЭКОНОМИИ (РЕЖИМ «БАННЕР») ================= */
    function ensureTooltipEl() {
        if (tipEl && tipEl.isConnected) return tipEl;
        mutateDom(() => {
            tipEl = document.createElement('div');
            tipEl.id = TOOLTIP_ID;
            document.body.appendChild(tipEl);
        });
        return tipEl;
    }

    function clearActiveOverlay() {
        activeOverlay = null;
        if (overlayMoveRaf) {
            cancelAnimationFrame(overlayMoveRaf);
            overlayMoveRaf = 0;
        }
    }

    function hideOriginalTooltip() {
        activeTipHost = null;
        if (tipEl && tipEl.style.display !== 'none') tipEl.style.display = 'none';
    }

    function syncTooltipHosts() {
        if (settings.originalMode !== 'tooltip' || !anyShow()) return;
        const origTips = document.querySelectorAll('[data-uah2rub-orig-tip="1"]');
        if (!origTips.length) return;
        const toAssign = [];
        for (let i = 0; i < origTips.length; i++) {
            const origEl = origTips[i];
            if (!origEl.isConnected || isInsideOwnContainer(origEl)) continue;
            const styleTarget = getPriceStyleTarget(origEl);
            const existing = styleTarget.closest('[data-uah2rub-tip-host="1"]');
            if (existing && tipHostOrigMap.get(existing) === origEl) continue;
            const hoverHost = findDiscountHoverHost(styleTarget, origEl);
            if (hoverHost && (hoverHost.dataset.uah2rubTipHost !== '1' || tipHostOrigMap.get(hoverHost) !== origEl)) {
                toAssign.push({ hoverHost, origEl });
            }
        }
        if (!toAssign.length) return;
        mutateDom(() => {
            for (let i = 0; i < toAssign.length; i++) {
                const { hoverHost, origEl } = toAssign[i];
                if (!hoverHost.isConnected || !origEl.isConnected) continue;
                hoverHost.dataset.uah2rubTipHost = '1';
                tipHostOrigMap.set(hoverHost, origEl);
            }
        });
    }

    function findFinalPriceForTooltip(origEl, anchorEl) {
        if (!origEl || !anchorEl) return null;
        const scopes = [];
        const classicPrices = origEl.closest('.discount_prices');
        if (classicPrices && anchorEl.contains(classicPrices)) scopes.push(classicPrices);
        scopes.push(anchorEl);

        for (let s = 0; s < scopes.length; s++) {
            const candidates = scopes[s].querySelectorAll('[data-uah2rub-orig="0"]');
            let fallback = null;
            for (let i = 0; i < candidates.length; i++) {
                const f = candidates[i];
                if (isInsideOwnContainer(f) || f.dataset.uah2rubWalletPrice === '1') continue;
                const v = parseFloat(f.dataset.uah2rub);
                const cur = f.dataset.uah2rubCur || '';
                if (!isFinite(v) || !cur) continue;
                if (isVisibleElement(f)) return { v, cur };
                if (!fallback) fallback = { v, cur };
            }
            if (fallback) return fallback;
        }
        const paired = findPairedFinalForOrig(origEl);
        if (paired) {
            const v = parseFloat(paired.dataset.uah2rub);
            const cur = paired.dataset.uah2rubCur || '';
            if (isFinite(v) && cur) return { v, cur };
        }
        return null;
    }

    function showOriginalTooltip(origEl, anchorEl) {
        if (!origEl || !anchorEl || settings.originalMode !== 'tooltip' || !anyShow()) {
            hideOriginalTooltip();
            return;
        }
        const value = parseFloat(origEl.dataset.uah2rub);
        const cur = origEl.dataset.uah2rubCur || 'RUB';
        if (!isFinite(value)) {
            hideOriginalTooltip();
            return;
        }

        const entries = getDisplayEntries(value, cur, activeBannerOrder);
        if (!entries.length) {
            hideOriginalTooltip();
            return;
        }

        let savingsEntries = [];
        const finalInfo = findFinalPriceForTooltip(origEl, anchorEl);
        if (finalInfo) {
            const finalInCur = convert(finalInfo.v, finalInfo.cur, cur);
            if (isFinite(finalInCur) && value > finalInCur + 0.01) {
                savingsEntries = getDisplayEntries(value - finalInCur, cur, activeBannerOrder);
            }
        }

        activeTipHost = anchorEl;
        const box = ensureTooltipEl();

        mutateDom(() => {
            const topBar = document.createElement('div');
            topBar.className = 'sp-tip-top';

            const sec = document.createElement('div');
            sec.className = 'sp-tip-sec';

            const title = document.createElement('div');
            title.className = 'sp-tip-title';
            title.textContent = 'Без скидки';

            const prices = document.createElement('div');
            prices.className = 'sp-tip-prices';
            prices.append(...buildEntryNodes(entries, true));

            sec.append(title, prices);

            if (savingsEntries.length) {
                const savSub = document.createElement('div');
                savSub.className = 'sp-tip-sub';

                const savTitle = document.createElement('div');
                savTitle.className = 'sp-tip-title sp-tip-title-sav';
                savTitle.textContent = 'Экономия';

                const savPrices = document.createElement('div');
                savPrices.className = 'sp-tip-prices sp-tip-prices-sav';
                savPrices.append(...buildEntryNodes(savingsEntries, true));

                savSub.append(savTitle, savPrices);
                sec.append(savSub);
            }

            box.replaceChildren(topBar, sec);
            box.style.visibility = 'hidden';
            box.style.left = '0px';
            box.style.top = '0px';
            box.style.display = 'inline-flex';
        });

        try {
            const rect = anchorEl.getBoundingClientRect();
            const tipRect = box.getBoundingClientRect();
            let left = rect.left + (rect.width - tipRect.width) / 2;
            let top = rect.top - tipRect.height - 8;

            if (left < 8) left = 8;
            if (left + tipRect.width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - tipRect.width - 8);
            if (top < 8) top = rect.bottom + 8;

            box.style.left = Math.round(left) + 'px';
            box.style.top = Math.round(top) + 'px';
            box.style.visibility = 'visible';
        } catch (e) {
            hideOriginalTooltip();
        }
    }

    function rectsOverlap(a, b) {
        return a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 &&
            a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    }

    function filterOverlappingHosts(overlayEl, nodeList) {
        if (!nodeList || !nodeList.length) return [];
        let oRect;
        try { oRect = overlayEl.getBoundingClientRect(); } catch (e) { return []; }
        if (oRect.width <= 0 || oRect.height <= 0) return [];
        const matched = [];
        for (let i = 0; i < nodeList.length; i++) {
            const h = nodeList[i];
            try {
                if (rectsOverlap(oRect, h.getBoundingClientRect())) matched.push(h);
            } catch (e) {}
        }
        return matched;
    }

    function hitTestOverlayHosts(hosts, x, y) {
        for (let i = 0; i < hosts.length; i++) {
            const h = hosts[i];
            if (!h || !h.isConnected || h.dataset.uah2rubTipHost !== '1') continue;
            try {
                const r = h.getBoundingClientRect();
                if (r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
                    return h;
                }
            } catch (e) {}
        }
        return null;
    }

    function findTipOverlay(target) {
        if (!target || target.nodeType !== 1 || isInsideOwnContainer(target)) return null;

        const classicOverlay = target.closest('.tab_item_overlay');
        if (classicOverlay) {
            const row = classicOverlay.closest('.tab_item, .bundle_package_item') || classicOverlay.parentElement;
            if (!row) return null;
            const hosts = filterOverlappingHosts(classicOverlay, row.querySelectorAll('[data-uah2rub-tip-host="1"]'));
            return hosts.length ? { el: classicOverlay, hosts } : null;
        }

        const link = target.closest('a[href]');
        if (link && link.childElementCount <= 1 && !(link.textContent || '').trim()) {
            const parent = link.parentElement;
            if (parent && parent !== document.body) {
                const rawHosts = parent.querySelectorAll('[data-uah2rub-tip-host="1"]');
                if (rawHosts.length && rawHosts.length <= 4) {
                    const hosts = filterOverlappingHosts(link, rawHosts);
                    return hosts.length ? { el: link, hosts } : null;
                }
            }
        }
        return null;
    }

    function activateTipHost(host) {
        if (!host) {
            if (activeTipHost) hideOriginalTooltip();
            return;
        }
        if (activeTipHost === host) return;
        const mappedOrig = tipHostOrigMap.get(host);
        const origEl = (mappedOrig && mappedOrig.isConnected && mappedOrig.dataset.uah2rubOrigTip === '1')
            ? mappedOrig
            : host.querySelector('[data-uah2rub-orig-tip="1"]');
        if (origEl) {
            showOriginalTooltip(origEl, host);
        } else {
            tipHostOrigMap.delete(host);
            delete host.dataset.uah2rubTipHost;
            hideOriginalTooltip();
        }
    }

    function setupOriginalTooltip() {
        document.addEventListener('mouseover', ev => {
            if (settings.originalMode !== 'tooltip' || !anyShow()) return;
            const target = ev.target;
            if (!target || target.nodeType !== 1) return;

            const host = target.closest('[data-uah2rub-tip-host="1"]');
            if (host) {
                clearActiveOverlay();
                activateTipHost(host);
                return;
            }

            const overlay = findTipOverlay(target);
            if (overlay) {
                if (overlayMoveRaf) {
                    cancelAnimationFrame(overlayMoveRaf);
                    overlayMoveRaf = 0;
                }
                activeOverlay = overlay;
                activateTipHost(hitTestOverlayHosts(overlay.hosts, ev.clientX, ev.clientY));
                return;
            }

            clearActiveOverlay();
            if (activeTipHost) hideOriginalTooltip();
        });

        document.addEventListener('mousemove', ev => {
            if (!activeOverlay) return;
            lastMouseX = ev.clientX;
            lastMouseY = ev.clientY;
            if (overlayMoveRaf) return;
            overlayMoveRaf = requestAnimationFrame(() => {
                overlayMoveRaf = 0;
                if (!activeOverlay) return;
                if (settings.originalMode !== 'tooltip' || !anyShow() || !activeOverlay.el.isConnected) {
                    clearActiveOverlay();
                    hideOriginalTooltip();
                    return;
                }
                activateTipHost(hitTestOverlayHosts(activeOverlay.hosts, lastMouseX, lastMouseY));
            });
        }, { passive: true });

        document.addEventListener('mouseout', ev => {
            const rel = ev.relatedTarget;
            if (activeOverlay) {
                if (rel && rel.nodeType === 1 && activeOverlay.el.contains(rel)) return;
                clearActiveOverlay();
                if (activeTipHost) hideOriginalTooltip();
                return;
            }
            if (!activeTipHost) return;
            if (rel && rel.nodeType === 1 && rel.closest('[data-uah2rub-tip-host="1"]') === activeTipHost) return;
            hideOriginalTooltip();
        });

        const dismissAll = () => {
            clearActiveOverlay();
            hideOriginalTooltip();
        };
        document.addEventListener('pointerdown', dismissAll, { passive: true });
        window.addEventListener('scroll', ev => {
            const t = ev.target;
            const isDocScroll = t === document || t === window;
            if (activeOverlay && (isDocScroll || (t && t.nodeType === 1 && t.contains(activeOverlay.el)))) {
                clearActiveOverlay();
            }
            if (activeTipHost && (isDocScroll || (t && t.nodeType === 1 && t.contains(activeTipHost)))) {
                hideOriginalTooltip();
            }
        }, { passive: true, capture: true });
        window.addEventListener('blur', dismissAll);
    }

    /* ================= ОТРИСОВКА ЦЕН ================= */
    function formatOriginalText(num, cur, before) {
        const sym = CUR_SYMBOL[cur] || '';
        return before ? sym + num : num + sym;
    }

    function fillPrice(el, value, num, cur, before, precomputedOrig = null, precomputedStrikeNode = null, precomputedKeepHBox = undefined, precomputedNativeH = 0) {
        if (!el) return;

        // 1. Заголовки сумм на странице пополнения
        if (el.dataset && el.dataset.uah2rubAfHeading === '1') {
            const originalText = formatOriginalText(num, cur, before);
            mutateDom(() => {
                markOwnMutated(el);
                if (!anyShow() || !(cur in CUR_INFO)) {
                    el.replaceChildren(document.createTextNode(originalText));
                    el.dataset.uah2rubPlain = '1';
                } else {
                    delete el.dataset.uah2rubPlain;
                    el.replaceChildren(...buildEntryNodes([{ cur, text: fmtExactOrInt(value) }], true));
                }
                el.dataset.uah2rub = String(value);
                el.dataset.uah2rubSrc = num;
                el.dataset.uah2rubCur = cur;
                el.dataset.uah2rubBefore = before ? '1' : '0';
                delete el.dataset.uah2rubSkip;
            });
            return;
        }

        // 2. Блоки сумм на странице пополнения
        if (el.dataset && el.dataset.uah2rubAf === '1') {
            const origBox = el.previousElementSibling;
            const row = el.closest('.addfunds_area_purchase_game, .game_purchase_action_bg');
            if ((origBox && origBox.querySelector('input')) || (row && row.querySelector('input'))) {
                mutateDom(() => {
                    if (origBox) origBox.classList.remove(AF_HIDDEN_CLS);
                    el.remove();
                });
                return;
            }
            const entries = anyShow() ? getDisplayEntries(value, cur).filter(e => e.cur !== cur) : [];
            mutateDom(() => {
                markOwnMutated(el);
                if (entries.length) {
                    if (origBox) origBox.classList.add(AF_HIDDEN_CLS);
                    delete el.dataset.uah2rubPlain;
                    el.replaceChildren(...buildEntryNodes(entries, true));
                } else {
                    if (origBox) origBox.classList.remove(AF_HIDDEN_CLS);
                    el.textContent = '';
                    el.dataset.uah2rubPlain = '1';
                }
                el.dataset.uah2rub = String(value);
                el.dataset.uah2rubSrc = num;
                el.dataset.uah2rubCur = cur;
                el.dataset.uah2rubBefore = before ? '1' : '0';
                delete el.dataset.uah2rubSkip;
            });
            return;
        }

        const isWalletPrice = el.dataset && el.dataset.uah2rubWalletPrice === '1';
        const styleTarget = getPriceStyleTarget(el);

        let isOrig = false;
        let strikeNode = precomputedStrikeNode;
        if (!isWalletPrice) {
            if (precomputedOrig !== null) {
                isOrig = precomputedOrig;
            } else {
                const info = getOriginalPriceInfo(el);
                isOrig = info.isOrig;
                if (!strikeNode) strikeNode = info.strikeNode;
            }
        }

        const originalText = formatOriginalText(num, cur, before);
        const activeAny = anyShow();
        const willHideOrig = isOrig && activeAny && (
            settings.originalMode === 'off' ||
            settings.originalMode === 'tooltip' ||
            !activeAlwaysOrder.length
        );

        let keepHBox = precomputedKeepHBox;
        let keepNativeH = precomputedNativeH;
        if (willHideOrig && keepHBox === undefined) {
            keepHBox = findKeepHeightBox(el, styleTarget, false);
            if (keepHBox) {
                keepNativeH = !styleTarget.classList.contains(ORIG_HIDDEN_CLS)
                    ? measureKeepHeight(keepHBox)
                    : (parseFloat(keepHBox.dataset.uah2rubNativeH) || 0);
            }
        }

        mutateDom(() => {
            markOwnMutated(el);
            el.classList.remove(ALIGN_ORIG_CLS, ALIGN_FINAL_CLS);
            delete el.dataset.uah2rubAlignKey;

            if (isWalletPrice) styleTarget.classList.toggle(WALLET_CLS, activeAny);

            el.dataset.uah2rubOrig = isOrig ? '1' : '0';
            if (isOrig && strikeNode) strikeNodeMap.set(el, strikeNode);

            if (isOrig && activeAny) {
                styleTarget.classList.add(ORIG_CLASS, NOSTRIKE_CLS);
                if (strikeNode && strikeNode !== styleTarget) strikeNode.classList.add(NOSTRIKE_CLS);
            } else {
                styleTarget.classList.remove(ORIG_CLASS, NOSTRIKE_CLS, ORIG_HIDDEN_CLS, INLINE_ORIG_CLS);
                if (strikeNode && strikeNode !== styleTarget) strikeNode.classList.remove(NOSTRIKE_CLS);
            }

            if (willHideOrig && keepHBox) {
                applyKeepHeightUnsafe(el, keepHBox, keepNativeH);
            } else {
                releaseKeepHeightUnsafe(el);
            }

            if (!activeAny) {
                styleTarget.classList.remove(ORIG_HIDDEN_CLS, INLINE_ORIG_CLS);
                delete el.dataset.uah2rubOrigTip;
                el.replaceChildren(document.createTextNode(originalText));
                el.dataset.uah2rubPlain = '1';
            } else if (isWalletPrice && !settings.walletHeader) {
                // При отключённом «Валютном балансе» — валюта региона с флагом, как у остальных валют
                styleTarget.classList.remove(ORIG_HIDDEN_CLS);
                delete el.dataset.uah2rubOrigTip;
                if (cur in CUR_INFO) {
                    delete el.dataset.uah2rubPlain;
                    el.replaceChildren(...buildEntryNodes([{ cur, text: fmtNum(value) }], true));
                } else {
                    el.replaceChildren(document.createTextNode(originalText));
                    el.dataset.uah2rubPlain = '1';
                }
            } else if (isOrig && settings.originalMode === 'off') {
                styleTarget.classList.add(ORIG_HIDDEN_CLS);
                styleTarget.classList.remove(INLINE_ORIG_CLS);
                delete el.dataset.uah2rubOrigTip;
                el.replaceChildren(document.createTextNode(originalText));
                el.dataset.uah2rubPlain = '1';
            } else if (isOrig && settings.originalMode === 'tooltip') {
                styleTarget.classList.add(ORIG_HIDDEN_CLS);
                styleTarget.classList.remove(INLINE_ORIG_CLS);
                el.dataset.uah2rubOrigTip = '1';
                el.replaceChildren(document.createTextNode(originalText));
                el.dataset.uah2rubPlain = '1';
            } else if (isOrig) {
                delete el.dataset.uah2rubOrigTip;
                const entries = getDisplayEntries(value, cur, activeAlwaysOrder);
                if (entries.length) {
                    styleTarget.classList.remove(ORIG_HIDDEN_CLS);
                    delete el.dataset.uah2rubPlain;
                    el.replaceChildren(...buildEntryNodes(entries, isDlcPriceEl(styleTarget)));
                } else {
                    styleTarget.classList.add(ORIG_HIDDEN_CLS);
                    styleTarget.classList.remove(INLINE_ORIG_CLS);
                    el.replaceChildren(document.createTextNode(originalText));
                    el.dataset.uah2rubPlain = '1';
                }
            } else {
                styleTarget.classList.remove(ORIG_HIDDEN_CLS);
                delete el.dataset.uah2rubOrigTip;
                const entries = getDisplayEntries(value, cur, activePriceOrder);
                if (!entries.length) {
                    el.replaceChildren(document.createTextNode(originalText));
                    el.dataset.uah2rubPlain = '1';
                } else {
                    delete el.dataset.uah2rubPlain;
                    el.replaceChildren(...buildEntryNodes(entries, true));
                }
            }

            el.dataset.uah2rub = String(value);
            el.dataset.uah2rubSrc = num;
            el.dataset.uah2rubCur = cur;
            el.dataset.uah2rubBefore = before ? '1' : '0';
            delete el.dataset.uah2rubSkip;
        });
    }

    /* ================= ЭКОНОМИЯ И НЕХВАТКА БАЛАНСА В КОРЗИНЕ (/cart/) ================= */
    function isUserLoggedOut() {
        if (document.querySelector('#account_pulldown, #header_wallet_balance, .responsive_menu_user_wallet, [data-uah2rub-wallet]')) {
            return false;
        }
        return !!document.querySelector(
            '#global_actions a[href*="/login"], #global_header a.global_action_link[href*="/login"], [role="banner"] a[href*="/login/"]'
        );
    }

    function extractBalanceFromDoc(doc, includeBodyRegex = false) {
        if (!doc) return null;
        for (let i = 0; i < WALLET_EXTRACT_SELECTORS.length; i++) {
            const els = doc.querySelectorAll(WALLET_EXTRACT_SELECTORS[i]);
            for (let j = 0; j < els.length; j++) {
                if (els[j].closest && els[j].closest(HEADER_NON_WALLET_SELECTORS)) continue;
                const parsed = parseAllPrices(els[j].textContent || '');
                if (parsed.length) return { v: parsed[0].v, cur: parsed[0].cur };
            }
        }
        if (includeBodyRegex && doc.body) {
            const m = (doc.body.textContent || '').match(WALLET_BODY_RE);
            if (m) {
                const parsed = parseAllPrices(m[1]);
                if (parsed.length) return { v: parsed[0].v, cur: parsed[0].cur };
            }
        }
        return null;
    }

    function requestHtmlWithCookies(url, done) {
        const fullUrl = 'https://store.steampowered.com' + url;
        let settled = false;
        let activeReq = null;
        let abortCtrl = null;

        const finish = html => {
            if (settled) return;
            settled = true;
            clearTimeout(watchdog);
            done(html || '');
        };

        const watchdog = setTimeout(() => {
            try { if (abortCtrl) abortCtrl.abort(); } catch (e) {}
            try { if (activeReq && typeof activeReq.abort === 'function') activeReq.abort(); } catch (e) {}
            finish('');
        }, NET_WATCHDOG_MS);

        const tryGm = () => {
            if (settled) return;
            if (typeof GM_xmlhttpRequest !== 'function') { finish(''); return; }
            try {
                activeReq = GM_xmlhttpRequest({
                    method: 'GET',
                    url: fullUrl,
                    timeout: NET_TIMEOUT_MS,
                    onload(res) { finish(res.status >= 200 && res.status < 300 ? (res.responseText || '') : ''); },
                    onerror() { finish(''); },
                    ontimeout() { finish(''); },
                    onabort() { finish(''); }
                });
            } catch (e) { finish(''); }
        };

        if (typeof fetch === 'function') {
            try { abortCtrl = typeof AbortController === 'function' ? new AbortController() : null; } catch (e) {}
            const fetchOpts = { credentials: 'include' };
            if (abortCtrl) fetchOpts.signal = abortCtrl.signal;

            fetch(fullUrl, fetchOpts)
                .then(res => (res.ok ? res.text() : ''))
                .then(html => { if (html) finish(html); else tryGm(); })
                .catch(tryGm);
        } else {
            tryGm();
        }
    }

    function fetchWalletBalanceForCart() {
        if (walletFetchState !== 0 || !isCartPage() || isUserLoggedOut()) return;
        if (walletFetchFailedAt) {
            const failAge = Date.now() - walletFetchFailedAt;
            if (failAge >= 0 && failAge < WALLET_FAIL_BACKOFF_MS) return;
        }
        walletFetchState = 1;

        const urls = ['/steamaccount/addfunds/', '/account/'];
        const tryNext = idx => {
            if (idx >= urls.length) {
                walletFetchState = 0;
                walletFetchFailedAt = Date.now();
                return;
            }
            requestHtmlWithCookies(urls[idx], html => {
                if (html && html.length <= 2 * 1024 * 1024) {
                    try {
                        const doc = new DOMParser().parseFromString(html, 'text/html');
                        const bal = extractBalanceFromDoc(doc, true);
                        if (bal && isFinite(bal.v) && bal.cur) {
                            fetchedWallet = bal;
                            saveCachedWallet(bal);
                            walletFetchState = 2;
                            walletFetchFailedAt = 0;
                            updateCartHelper(true);
                            return;
                        }
                    } catch (e) {}
                }
                tryNext(idx + 1);
            });
        };
        tryNext(0);
    }

    function readWalletBalance() {
        if (isUserLoggedOut()) {
            fetchedWallet = null;
            return null;
        }

        const tagged = document.querySelector('[data-uah2rub-wallet]');
        if (tagged && !(tagged.closest && tagged.closest(HEADER_NON_WALLET_SELECTORS))) {
            const v = parseFloat(tagged.dataset.uah2rubWallet);
            const cur = tagged.dataset.uah2rubWalletCur;
            if (isFinite(v) && cur) {
                const bal = { v, cur };
                saveCachedWallet(bal);
                return bal;
            }
        }

        const domBal = extractBalanceFromDoc(document, false);
        if (domBal) { saveCachedWallet(domBal); return domBal; }

        if (isCartPage() && walletFetchState === 0) fetchWalletBalanceForCart();
        return fetchedWallet || loadCachedWallet();
    }

    function isVisibleElement(el) {
        if (!el || !el.isConnected) return false;
        try {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
        } catch (e) {
            return false;
        }
    }

    function isHiddenBySteamAncestor(el) {
        if (!el || !el.isConnected) return true;
        const start = getPriceStyleTarget(el).parentElement;
        let cur = start;
        for (let i = 0; i < 12 && cur && cur !== document.body; i++, cur = cur.parentElement) {
            if (cur.classList && cur.classList.contains(ORIG_HIDDEN_CLS)) continue;
            try {
                const cs = getComputedStyle(cur);
                if (cs.display === 'none' || cs.visibility === 'hidden') return true;
            } catch (e) {}
        }
        return false;
    }

    function getTypographySnapshot(el) {
        if (!el) return null;
        try {
            const cs = getComputedStyle(el);
            return {
                fontFamily: cs.fontFamily,
                fontSize: cs.fontSize,
                fontWeight: cs.fontWeight,
                letterSpacing: cs.letterSpacing,
                lineHeight: cs.lineHeight,
                color: cs.color
            };
        } catch (e) {
            return null;
        }
    }

    function applyTypography(dstEl, typo) {
        if (!dstEl || !typo) return;
        dstEl.style.setProperty('font-family', typo.fontFamily, 'important');
        dstEl.style.setProperty('font-size', typo.fontSize, 'important');
        dstEl.style.setProperty('font-weight', typo.fontWeight, 'important');
        dstEl.style.setProperty('letter-spacing', typo.letterSpacing, 'important');
        dstEl.style.setProperty('line-height', typo.lineHeight, 'important');
        dstEl.style.setProperty('color', typo.color, 'important');
    }

    function findPriceNodeInRow(row, labelEl) {
        const markedNodes = row.querySelectorAll('[data-uah2rub]');
        for (let i = markedNodes.length - 1; i >= 0; i--) {
            const m = markedNodes[i];
            if (isInsideOwnContainer(m) || m.dataset.uah2rubOrig === '1' || m.dataset.uah2rubWalletPrice === '1' || !isVisibleElement(m)) continue;
            const v = parseFloat(m.dataset.uah2rub);
            const cur = m.dataset.uah2rubCur || 'RUB';
            if (isFinite(v)) {
                return { priceEl: getPriceStyleTarget(m), v, cur };
            }
        }

        const nodes = row.querySelectorAll('*');
        for (let i = nodes.length - 1; i >= 0; i--) {
            const n = nodes[i];
            if (n === labelEl || n.contains(labelEl) || labelEl.contains(n)) continue;
            if (isInsideOwnContainer(n) || isAriaDiscountLabel(n) || !isVisibleElement(n)) continue;
            const parsed = parseAllPrices(n.textContent || '');
            if (parsed.length) {
                const lastP = parsed[parsed.length - 1];
                return { priceEl: n, v: lastP.v, cur: lastP.cur };
            }
        }
        return null;
    }

    function findCartTotalRow() {
        if (cachedCartTotal && cachedCartTotal.row.isConnected && isVisibleElement(cachedCartTotal.labelEl)) {
            const found = findPriceNodeInRow(cachedCartTotal.row, cachedCartTotal.labelEl);
            if (found) {
                return {
                    row: cachedCartTotal.row,
                    labelEl: cachedCartTotal.labelEl,
                    priceEl: found.priceEl,
                    v: found.v,
                    cur: found.cur
                };
            }
        }
        cachedCartTotal = null;

        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const p = node.parentElement;
                if (!p || SKIP_TAGS.has(p.tagName) || isInsideOwnContainer(p) || isAriaDiscountLabel(p)) {
                    return NodeFilter.FILTER_REJECT;
                }
                const t = (node.nodeValue || '').replace(/[\s\u00a0\u202f]+/g, ' ').trim().replace(/[:*]+$/, '').trim().toLowerCase();
                if (!t || t.length > 40) return NodeFilter.FILTER_SKIP;
                return CART_TOTAL_LABELS.has(t) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
            }
        });

        while (walker.nextNode()) {
            const labelEl = walker.currentNode.parentElement;
            if (!labelEl || !isVisibleElement(labelEl)) continue;

            let labelRect;
            try { labelRect = labelEl.getBoundingClientRect(); } catch (e) { continue; }

            let row = labelEl.parentElement;
            for (let depth = 0; depth < 4 && row && row !== document.body; depth++, row = row.parentElement) {
                let rowRect;
                try { rowRect = row.getBoundingClientRect(); } catch (e) { break; }
                if (rowRect.height > 160) break;

                const found = findPriceNodeInRow(row, labelEl);
                if (found) {
                    cachedCartTotal = { row, labelEl };
                    return { row, labelEl, priceEl: found.priceEl, v: found.v, cur: found.cur };
                }
            }

            const marked = document.querySelectorAll('[data-uah2rub]');
            for (let i = 0; i < marked.length; i++) {
                const m = marked[i];
                if (isInsideOwnContainer(m) || m.dataset.uah2rubOrig === '1' || m.dataset.uah2rubWalletPrice === '1') continue;
                try {
                    const mRect = m.getBoundingClientRect();
                    if (mRect.width === 0 || mRect.height === 0) continue;
                    if (Math.abs(mRect.top - labelRect.top) < 36 && mRect.left > labelRect.left) {
                        const v = parseFloat(m.dataset.uah2rub);
                        const cur = m.dataset.uah2rubCur || 'RUB';
                        if (isFinite(v)) {
                            let common = labelEl.parentElement;
                            while (common && common !== document.body && !common.contains(m)) {
                                common = common.parentElement;
                            }
                            const resRow = (common && common !== document.body) ? common : labelEl.parentElement;
                            if (!resRow || resRow === document.body) continue;
                            const resRect = resRow.getBoundingClientRect();
                            if (resRect.height > 180) continue;
                            cachedCartTotal = { row: resRow, labelEl };
                            return { row: resRow, labelEl, priceEl: getPriceStyleTarget(m), v, cur };
                        }
                    }
                } catch (e) {}
            }
        }
        return null;
    }

    function findCartItemsScopes(totalRow) {
        let totalBranch = totalRow;
        let cur = totalRow && totalRow.parentElement;
        while (cur && cur !== document.body) {
            if (cur.querySelector('#global_header, #global_actions')) break;

            const branchesBeforeTotal = [];
            const allItemBranches = [];
            let seenTotalBranch = false;

            for (let i = 0; i < cur.children.length; i++) {
                const ch = cur.children[i];
                if (ch === totalBranch) {
                    seenTotalBranch = true;
                    continue;
                }
                if (ch.matches(CART_NON_ITEM_SELECTORS) || isOwnNode(ch)) continue;
                const links = ch.querySelectorAll('a[href*="/app/"], a[href*="/sub/"], a[href*="/bundle/"]');
                let hasItemLink = false;
                for (let j = 0; j < links.length; j++) {
                    const a = links[j];
                    if (!a.closest(CART_NON_ITEM_SELECTORS) && isVisibleElement(a)) {
                        hasItemLink = true;
                        break;
                    }
                }
                if (hasItemLink) {
                    allItemBranches.push(ch);
                    if (!seenTotalBranch) branchesBeforeTotal.push(ch);
                }
            }

            if (branchesBeforeTotal.length) return branchesBeforeTotal;
            if (allItemBranches.length) return [allItemBranches[0]];

            totalBranch = cur;
            cur = cur.parentElement;
        }
        return [document.querySelector('[role="main"], #responsive_page_template_content') || document.body];
    }

    function findCartItemCard(itemContainer, totalRow) {
        if (!itemContainer) return null;
        let card = itemContainer;
        let cur = itemContainer.parentElement;
        for (let depth = 0; depth < 8 && cur && cur !== document.body; depth++, cur = cur.parentElement) {
            if (cur.contains(totalRow) || cur.matches(CART_NON_ITEM_SELECTORS)) break;
            let r;
            try { r = cur.getBoundingClientRect(); } catch (e) { break; }
            if (r.height > 420 || r.width > 1200) break;

            const finals = cur.querySelectorAll('[data-uah2rub-orig="0"]');
            let visibleFinals = 0;
            for (let i = 0; i < finals.length; i++) {
                const f = finals[i];
                if (isInsideOwnContainer(f) || f.dataset.uah2rubWalletPrice === '1' || !isVisibleElement(f)) continue;
                if (++visibleFinals > 1) break;
            }
            if (visibleFinals > 1) break;
            card = cur;
        }
        return card;
    }

    function isCartItemCard(card) {
        if (!card || !card.isConnected) return false;
        let hasRemove = false;

        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const p = node.parentElement;
                if (!p || SKIP_TAGS.has(p.tagName) || isOwnNode(p) || isInsideOwnContainer(p) || isAriaDiscountLabel(p)) {
                    return NodeFilter.FILTER_REJECT;
                }
                const txt = (node.nodeValue || '').trim();
                if (!txt || txt.length > 36) return NodeFilter.FILTER_SKIP;
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        while (walker.nextNode()) {
            const low = (walker.currentNode.nodeValue || '').replace(/[\s\u00a0\u202f]+/g, ' ').trim().toLowerCase();
            const isAdd = CART_ADD_TO_CART_LABELS.has(low);
            const isRem = !isAdd && CART_REMOVE_LABELS.has(low);
            if (!isAdd && !isRem) continue;

            const el = walker.currentNode.parentElement;
            if (!el || !isVisibleElement(el)) continue;
            if (el.closest('a[href*="/app/"], a[href*="/sub/"], a[href*="/bundle/"]')) continue;
            if (isAdd) return false;
            hasRemove = true;
        }
        if (hasRemove) return true;

        const dd = card.querySelector('[role="combobox"], [aria-haspopup="listbox"], [aria-haspopup="menu"], select, [class*="DropDown"]');
        return !!(dd && isVisibleElement(dd) && !isInsideOwnContainer(dd));
    }

    function extractCartItemQuantity(card) {
        if (!card) return 1;

        const numInputs = card.querySelectorAll('input[type="number"]');
        for (let i = 0; i < numInputs.length; i++) {
            const inp = numInputs[i];
            if (!isVisibleElement(inp) || isInsideOwnContainer(inp)) continue;
            const n = parseInt(inp.value, 10);
            if (isFinite(n) && n >= 2 && n <= 99) return n;
        }

        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const p = node.parentElement;
                if (!p || SKIP_TAGS.has(p.tagName) || isOwnNode(p) || isInsideOwnContainer(p) || isAriaDiscountLabel(p)) {
                    return NodeFilter.FILTER_REJECT;
                }
                if (p.closest('a[href*="/app/"], a[href*="/sub/"], a[href*="/bundle/"]')) {
                    return NodeFilter.FILTER_REJECT;
                }
                const txt = (node.nodeValue || '').trim();
                if (!txt || txt.length > 16) return NodeFilter.FILTER_SKIP;
                return CART_QTY_TEXT_RE.test(txt) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
            }
        });

        while (walker.nextNode()) {
            const el = walker.currentNode.parentElement;
            if (!el || !isVisibleElement(el)) continue;
            const m = (walker.currentNode.nodeValue || '').trim().match(CART_QTY_TEXT_RE);
            if (m) {
                const n = parseInt(m[1] || m[2], 10);
                if (isFinite(n) && n >= 2 && n <= 99) return n;
            }
        }
        return 1;
    }

    function computeCartSavings(total) {
        if (!total || !total.row || !total.cur) return 0;

        const scopes = findCartItemsScopes(total.row);
        const origNodes = [];
        const seenOrigs = new Set();
        for (let s = 0; s < scopes.length; s++) {
            const list = scopes[s].querySelectorAll('[data-uah2rub-orig="1"]');
            for (let k = 0; k < list.length; k++) {
                if (!seenOrigs.has(list[k])) {
                    seenOrigs.add(list[k]);
                    origNodes.push(list[k]);
                }
            }
        }
        if (!origNodes.length) return 0;

        const usedFinals = new Set();
        let sum = 0;

        for (let i = 0; i < origNodes.length; i++) {
            const origEl = origNodes[i];
            if (
                isInsideOwnContainer(origEl) ||
                total.row.contains(origEl) ||
                origEl.closest(CART_NON_ITEM_SELECTORS) ||
                isHiddenBySteamAncestor(origEl)
            ) continue;

            const origVal = parseFloat(origEl.dataset.uah2rub);
            const origCur = origEl.dataset.uah2rubCur || total.cur;
            if (!isFinite(origVal)) continue;

            const startEl = getPriceStyleTarget(origEl);
            let container = startEl.parentElement;
            for (let depth = 0; depth < 7 && container && container !== document.body; depth++, container = container.parentElement) {
                if (container.contains(total.row)) break;

                let cRect;
                try { cRect = container.getBoundingClientRect(); } catch (e) { break; }
                if (cRect.height > 280 || cRect.width > 1100) break;
                if (cRect.width === 0 || cRect.height === 0) continue;

                const candidates = container.querySelectorAll('[data-uah2rub-orig="0"]');
                let singleFinal = null;
                let count = 0;
                for (let j = 0; j < candidates.length; j++) {
                    const f = candidates[j];
                    if (
                        isInsideOwnContainer(f) ||
                        f.dataset.uah2rubWalletPrice === '1' ||
                        total.row.contains(f) ||
                        f.closest(CART_NON_ITEM_SELECTORS) ||
                        !isVisibleElement(f)
                    ) continue;
                    count++;
                    if (count > 1) break;
                    singleFinal = f;
                }

                if (count === 1 && singleFinal) {
                    if (!usedFinals.has(singleFinal)) {
                        const card = findCartItemCard(container, total.row);
                        if (!isCartItemCard(card)) break;

                        usedFinals.add(singleFinal);
                        const finalVal = parseFloat(singleFinal.dataset.uah2rub);
                        const finalCur = singleFinal.dataset.uah2rubCur || total.cur;
                        if (isFinite(finalVal)) {
                            const origInCur = convert(origVal, origCur, total.cur);
                            const finalInCur = convert(finalVal, finalCur, total.cur);
                            if (
                                isFinite(origInCur) &&
                                isFinite(finalInCur) &&
                                (!isFinite(total.v) || finalInCur <= total.v + 0.05) &&
                                origInCur > finalInCur + 0.01
                            ) {
                                let qty = extractCartItemQuantity(card);
                                if (qty > 1 && isFinite(total.v) && finalInCur * qty > total.v + 0.05) {
                                    qty = 1;
                                }
                                sum += (origInCur - finalInCur) * qty;
                            }
                        }
                    }
                    break;
                }
                if (count > 1) break;
            }
        }

        return sum;
    }

    function clearCartDecorations() {
        document.querySelectorAll(CART_DECOR_SELECTOR).forEach(el => {
            el.classList.remove(...CART_DECOR_CLASSES);
            if (el.parentElement && el.parentElement.style.getPropertyValue('--se-cart-gap')) {
                el.parentElement.style.removeProperty('--se-cart-gap');
            }
        });
    }

    function computeExtraCartGap(parentEl) {
        if (!parentEl) return CART_GAP_PX;
        try {
            const cs = getComputedStyle(parentEl);
            const nativeGap = /flex|grid/.test(cs.display) ? (parseFloat(cs.rowGap) || 0) : 0;
            return Math.max(0, Math.round(CART_GAP_PX - nativeGap));
        } catch (e) {
            return CART_GAP_PX;
        }
    }

    function renderCartBox(id, anchor, className, labelText, amount, cur, lblTypo, valTypo, isMulti) {
        let box = document.getElementById(id);
        if (!box) {
            box = document.createElement('div');
            box.id = id;
        }
        if (box.previousElementSibling !== anchor) anchor.after(box);
        const cls = [];
        if (className) cls.push(className);
        if (isMulti) cls.push(CART_MULTI_CLS);
        box.className = cls.join(' ');

        const lbl = document.createElement('span');
        lbl.className = 'sp-diff-lbl ' + CART_LABEL_CLS;
        lbl.textContent = labelText;
        applyTypography(lbl, lblTypo);

        const valSpan = document.createElement('span');
        valSpan.className = 'sp-diff-val ' + CART_FLOW_CLS;
        applyTypography(valSpan, valTypo);
        valSpan.replaceChildren(...buildEntryNodes(getDisplayEntries(amount, cur), true));

        box.replaceChildren(lbl, valSpan);
        return box;
    }

    function scheduleCartCheck() {
        if (!isCartPage() || cartCheckTimer) return;
        cartCheckTimer = setTimeout(() => {
            cartCheckTimer = 0;
            updateCartHelper(false);
        }, 250);
    }

    function updateCartHelper(force = false) {
        if (!isCartPage()) return;

        const existingDiff = document.getElementById(CART_DIFF_ID);
        const existingSav  = document.getElementById(CART_SAVINGS_ID);
        const total = (settings.cartSavings || settings.cartHelper) && anyShow() ? findCartTotalRow() : null;

        if (!total || !total.row) {
            cachedCartTotal = null;
            lastCartRenderKey = '';
            if (existingSav || existingDiff || document.querySelector('.' + CART_TOTAL_CLS)) {
                mutateDom(() => {
                    clearCartDecorations();
                    if (existingSav) existingSav.remove();
                    if (existingDiff) existingDiff.remove();
                });
            }
            return;
        }

        const totalSavings = settings.cartSavings ? computeCartSavings(total) : 0;
        const hasSavings = settings.cartSavings && isFinite(totalSavings) && totalSavings > 0.01;

        const wallet = settings.cartHelper ? readWalletBalance() : null;
        const walletInCur = wallet ? convert(wallet.v, wallet.cur, total.cur) : NaN;
        const hasDiff = settings.cartHelper && isFinite(walletInCur);

        const isMulti = activePriceOrder.length >= 3;
        const lblTypo = getTypographySnapshot(total.labelEl);
        const valTypo = getTypographySnapshot(total.priceEl || total.labelEl);
        const activeRatesKey = activePriceOrder.map(c => c + ':' + (c === 'RUB' ? 1 : rates[c])).join(',');
        const extraGap = computeExtraCartGap(total.row.parentElement);

        const firstTotalItem = total.row.querySelector('.' + ITEM_CLASS);
        const totalFlowEl = firstTotalItem ? firstTotalItem.parentElement : null;

        const renderKey = [
            total.v, total.cur,
            isMulti ? 1 : 0,
            settings.priceRounding,
            hasSavings ? Math.round(totalSavings * 100) : 0,
            hasDiff ? wallet.v + ':' + wallet.cur : 'no-wallet',
            activeRatesKey,
            extraGap,
            lblTypo ? lblTypo.fontSize + '/' + lblTypo.fontWeight : '',
            valTypo ? valTypo.fontSize + '/' + valTypo.fontWeight : ''
        ].join('|');

        const expectedLast = hasDiff ? existingDiff : (hasSavings ? existingSav : total.row);
        const prevEl = total.row.previousElementSibling;
        const nextEl = expectedLast ? expectedLast.nextElementSibling : null;

        const structureOk =
            total.row.classList.contains(CART_TOTAL_CLS) &&
            total.row.classList.contains(CART_MULTI_CLS) === isMulti &&
            (!totalFlowEl || totalFlowEl === total.row || totalFlowEl.classList.contains(CART_FLOW_CLS)) &&
            !!(expectedLast && expectedLast.classList.contains(CART_LAST_CLS)) &&
            (!prevEl || isOwnNode(prevEl) || prevEl.classList.contains(CART_PREV_CLS)) &&
            (!nextEl || isOwnNode(nextEl) || nextEl.classList.contains(CART_NEXT_CLS)) &&
            (hasSavings ? !!(existingSav && existingSav.isConnected && existingSav.previousElementSibling === total.row && existingSav.classList.contains(CART_MULTI_CLS) === isMulti) : !existingSav) &&
            (hasDiff ? !!(existingDiff && existingDiff.isConnected && existingDiff.previousElementSibling === (hasSavings ? existingSav : total.row) && existingDiff.classList.contains(CART_MULTI_CLS) === isMulti) : !existingDiff);

        if (!force && structureOk && renderKey === lastCartRenderKey) return;
        lastCartRenderKey = renderKey;

        mutateDom(() => {
            try {
                clearCartDecorations();
                if (total.row.parentElement) {
                    total.row.parentElement.style.setProperty('--se-cart-gap', extraGap + 'px');
                }

                // 1. Голубая рамка «Общая стоимость»
                total.row.classList.add(CART_TOTAL_CLS);
                if (isMulti) total.row.classList.add(CART_MULTI_CLS);

                // Неразрывный заголовок «Общая стоимость»
                if (total.labelEl && total.labelEl !== total.row) {
                    let lblCur = total.labelEl;
                    while (lblCur && lblCur !== total.row) {
                        if (totalFlowEl && lblCur.contains(totalFlowEl)) break;
                        lblCur.classList.add(CART_LABEL_CLS);
                        lblCur = lblCur.parentElement;
                    }
                }

                // Потоковое выравнивание валют с переносом строк для «Общей стоимости»
                if (totalFlowEl && totalFlowEl !== total.row) {
                    totalFlowEl.classList.add(CART_FLOW_CLS);
                    let hostCur = totalFlowEl.parentElement;
                    while (hostCur && hostCur !== total.row) {
                        if (total.labelEl && hostCur.contains(total.labelEl)) break;
                        hostCur.classList.add(CART_VAL_HOST_CLS);
                        hostCur = hostCur.parentElement;
                    }
                }

                // 2. Зелёная плашка «Общая экономия» (выше нехватки баланса)
                let savBox = null;
                if (hasSavings) {
                    savBox = renderCartBox(
                        CART_SAVINGS_ID, total.row, '', 'Общая экономия',
                        totalSavings, total.cur, lblTypo, valTypo, isMulti
                    );
                } else if (existingSav) {
                    existingSav.remove();
                }

                // 3. Янтарная/зелёная плашка «Не хватает на балансе» / «Остаток после покупки»
                let diffBox = null;
                if (hasDiff) {
                    const diff = total.v - walletInCur;
                    const isShort = diff > 0.01;
                    diffBox = renderCartBox(
                        CART_DIFF_ID,
                        savBox || total.row,
                        isShort ? 'sp-short' : 'sp-ok',
                        isShort ? 'Не хватает на балансе' : 'Остаток после покупки',
                        isShort ? diff : Math.max(0, walletInCur - total.v),
                        total.cur,
                        lblTypo,
                        valTypo,
                        isMulti
                    );
                } else if (existingDiff) {
                    existingDiff.remove();
                }

                // 4. Выравниваем все вертикальные промежутки вокруг плашек
                const prev = total.row.previousElementSibling;
                if (prev && !isOwnNode(prev)) prev.classList.add(CART_PREV_CLS);

                const lastBox = diffBox || savBox || total.row;
                lastBox.classList.add(CART_LAST_CLS);

                const next = lastBox.nextElementSibling;
                if (next && !isOwnNode(next)) next.classList.add(CART_NEXT_CLS);
            } catch (e) {}
        });
    }

    /* ================= ПОЛНОЕ ОБНОВЛЕНИЕ DOM ================= */
    function refreshAll(updateTamperMenu = false) {
        syncActiveCurrencyLists();
        clearActiveOverlay();
        hideOriginalTooltip();
        cleanupAddFundsCustomRows();

        const shouldHideOrig = anyShow() && (
            settings.originalMode === 'off' ||
            settings.originalMode === 'tooltip' ||
            !activeAlwaysOrder.length
        );

        // Снимаем двухстрочный стек на главной до замера нативной высоты подложек
        if (shouldHideOrig && hasAlignedOrStacked) {
            const stacked = document.querySelectorAll(ALL_STACK_SELECTOR);
            if (stacked.length) {
                mutateDom(() => {
                    for (let i = 0; i < stacked.length; i++) {
                        stacked[i].classList.remove(...ALL_STACK_CLASSES);
                    }
                });
            }
        }

        const srcEls = Array.from(document.querySelectorAll('[data-uah2rub-src]'));
        const keepMeta = new Map();
        if (shouldHideOrig) {
            for (let i = 0; i < srcEls.length; i++) {
                const el = srcEls[i];
                if (el.dataset.uah2rubOrig !== '1') continue;
                stackPairMap.delete(el);
                const styleTarget = getPriceStyleTarget(el);
                const box = findKeepHeightBox(el, styleTarget, false);
                const h = box
                    ? (!styleTarget.classList.contains(ORIG_HIDDEN_CLS)
                        ? measureKeepHeight(box)
                        : (parseFloat(box.dataset.uah2rubNativeH) || 0))
                    : 0;
                keepMeta.set(el, { box, h });
            }
        }

        const rescanEls = [];
        mutateDom(() => {
            document.querySelectorAll('[data-uah2rub-tip-host]').forEach(el => {
                tipHostOrigMap.delete(el);
                delete el.dataset.uah2rubTipHost;
            });
            for (let i = 0; i < srcEls.length; i++) {
                const el = srcEls[i];
                if (!el.isConnected) continue;
                const value = parseFloat(el.dataset.uah2rub);
                const cur = el.dataset.uah2rubCur || 'RUB';
                const before = el.dataset.uah2rubBefore === '1';

                if (el.dataset.uah2rubAf !== '1' && !el.classList.contains(WRAP_CLASS)) {
                    const curText = (el.textContent || '').trim();
                    if (hasCurrencySymbol(curText)) {
                        const isPlain = el.dataset.uah2rubPlain === '1';
                        const expectedPlain = formatOriginalText(el.dataset.uah2rubSrc, cur, before).trim();
                        if (!isPlain || curText !== expectedPlain) {
                            clearPriceMarkersUnsafe(el);
                            rescanEls.push(el);
                            continue;
                        }
                    }
                }

                if (isFinite(value)) {
                    const km = keepMeta.get(el);
                    fillPrice(el, value, el.dataset.uah2rubSrc, cur, before, null, null, km ? km.box : undefined, km ? km.h : 0);
                }
            }
            if (!anyShow()) {
                document.querySelectorAll('[data-uah2rub-disc="1"]').forEach(el => {
                    delete el.dataset.uah2rubDiscChecked;
                });
                document.querySelectorAll('[data-uah2rub-disc-nostrike="1"]').forEach(el => {
                    el.classList.remove(NOSTRIKE_CLS);
                    delete el.dataset.uah2rubDiscNostrike;
                });
                document.querySelectorAll('[data-uah2rub-disc-nobg="1"]').forEach(el => {
                    el.classList.remove(NOSTRIKE_BG_CLS);
                    delete el.dataset.uah2rubDiscNobg;
                });
                document.querySelectorAll('[data-uah2rub-disc-strike-child="1"]').forEach(el => {
                    el.classList.remove(STRIKE_CHILD_CLS);
                    delete el.dataset.uah2rubDiscStrikeChild;
                });
            }
        });

        for (let i = 0; i < rescanEls.length; i++) {
            if (rescanEls[i].isConnected) scan(rescanEls[i], false);
        }

        if (anyShow()) {
            recheckDiscountStrikes(false);
            syncTooltipHosts();
        }
        alignOriginalPriceColumns(true);
        syncKeepHeights();
        updateCartHelper(true);
        updateMenuUI();
        if (updateTamperMenu) registerMenuCommands();
    }

    /* ================= ПОДДЕРЖКА SPA-ПЕРЕХОДОВ STEAM ================= */
    function clearSpaClickTimers() {
        for (let i = 0; i < spaClickTimers.length; i++) clearTimeout(spaClickTimers[i]);
        spaClickTimers = [];
    }

    function clearRouteTimers() {
        for (let i = 0; i < routeTimers.length; i++) clearTimeout(routeTimers[i]);
        routeTimers = [];
        clearSpaClickTimers();
        if (cartCheckTimer) {
            clearTimeout(cartCheckTimer);
            cartCheckTimer = 0;
        }
    }

    function scheduleRouteTask(fn, delay) {
        const id = setTimeout(() => {
            const idx = routeTimers.indexOf(id);
            if (idx !== -1) routeTimers.splice(idx, 1);
            fn();
        }, delay);
        routeTimers.push(id);
    }

    function handleRouteChange() {
        const nextRouteKey = location.pathname + location.search;
        if (nextRouteKey === lastRouteKey) return;

        const prevPath = lastPathname;
        const prevWasHome = location.hostname === 'store.steampowered.com' && (prevPath === '/' || prevPath === '');
        const prevWasCart = location.hostname === 'store.steampowered.com' && prevPath.startsWith('/cart');
        const prevWasMarket = location.hostname === 'steamcommunity.com' && prevPath.startsWith('/market');

        lastPathname = location.pathname;
        lastRouteKey = nextRouteKey;
        syncRootModeClass();

        clearRouteTimers();
        clearVisObserver();
        clearActiveOverlay();
        hideOriginalTooltip();
        cachedCartTotal = null;
        lastCartRenderKey = '';

        const nowHome = isHomePage();
        const nowCart = isCartPage();
        const nowMarket = isMarketPage();

        if (prevWasCart && !nowCart) {
            mutateDom(() => {
                clearCartDecorations();
                const sav = document.getElementById(CART_SAVINGS_ID);
                const diff = document.getElementById(CART_DIFF_ID);
                if (sav) sav.remove();
                if (diff) diff.remove();
            });
        }

        if (nowCart) {
            walletFetchFailedAt = 0;
            if (walletFetchState === 2) walletFetchState = 0;
            if (settings.cartHelper) readWalletBalance();
        }

        if (prevWasMarket !== nowMarket) {
            refreshAll(false);
        } else if (prevWasHome !== nowHome) {
            alignOriginalPriceColumns(true);
        }

        // Отложенное сканирование для React/SPA-компонентов Steam, рендерящихся после смены URL
        const delays = nowCart ? [150, 650, 1600] : [150, 750];
        for (let i = 0; i < delays.length; i++) {
            const forceCart = i === 0;
            scheduleRouteTask(() => {
                if (!document.body) return;
                scan(document.body, false);
                recheckDiscountStrikes(false);
                syncTooltipHosts();
                alignOriginalPriceColumns(false);
                syncKeepHeights();
                if (isAddFundsPage()) cleanupAddFundsCustomRows();
                if (isCartPage()) {
                    if (settings.cartHelper) readWalletBalance();
                    updateCartHelper(forceCart);
                }
            }, delays[i]);
        }
    }

    function setupSpaNavigation() {
        const wrapHistoryMethod = method => {
            try {
                const orig = history[method];
                if (typeof orig !== 'function') return;
                history[method] = function (...args) {
                    const res = orig.apply(this, args);
                    handleRouteChange();
                    return res;
                };
            } catch (e) {}
        };

        wrapHistoryMethod('pushState');
        wrapHistoryMethod('replaceState');
        window.addEventListener('popstate', handleRouteChange);

        try {
            if (window.navigation && typeof window.navigation.addEventListener === 'function') {
                window.navigation.addEventListener('navigatesuccess', handleRouteChange);
            }
        } catch (e) {}

        // Резервный перехват SPA-переходов по внутренним ссылкам (для изолированной песочницы в Firefox и др.)
        document.addEventListener('click', ev => {
            const a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
            if (!a || a.target === '_blank' || isInsideOwnContainer(a)) return;
            try {
                const url = new URL(a.href, location.href);
                if (url.origin !== location.origin || (url.pathname + url.search) === lastRouteKey) return;
                clearSpaClickTimers();
                spaClickTimers.push(setTimeout(handleRouteChange, 60));
                spaClickTimers.push(setTimeout(handleRouteChange, 300));
            } catch (e) {}
        }, { capture: true, passive: true });
    }

    /* ================= ДВУХФАЗНОЕ СКАНИРОВАНИЕ DOM (READ → WRITE, REACT-SAFE) ================= */
    function mountPriceWraps(node, matches, isAfHeading, isOrig, strikeNode, keepHBox = undefined, nativeH = 0) {
        if (!node.isConnected) return;
        if (node.nextSibling && node.nextSibling.nodeType === 1 && node.nextSibling.classList.contains(HOST_CLASS)) return;

        markOwnMutated(node);
        if (node.parentElement) markOwnMutated(node.parentElement);

        const origText = node.nodeValue;
        const host = document.createElement('span');
        host.className = HOST_CLASS;
        const wraps = [];

        for (let k = 0; k < matches.length; k++) {
            if (k > 0) {
                const between = origText.slice(matches[k - 1].end, matches[k].index);
                if (between) host.appendChild(document.createTextNode(between));
            }
            const wrap = document.createElement('span');
            wrap.className = WRAP_CLASS;
            if (isAfHeading) wrap.dataset.uah2rubAfHeading = '1';
            host.appendChild(wrap);
            wraps.push({ wrap, match: matches[k] });
        }

        const suffix = origText.slice(matches[matches.length - 1].end);
        if (suffix) host.appendChild(document.createTextNode(suffix));
        node.nodeValue = origText.slice(0, matches[0].index);
        node.after(host);

        for (let k = 0; k < wraps.length; k++) {
            const m = wraps[k].match;
            fillPrice(
                wraps[k].wrap, m.v, m.num, m.cur, m.before,
                isAfHeading ? false : isOrig,
                isAfHeading ? null : strikeNode,
                isAfHeading ? null : keepHBox,
                isAfHeading ? 0 : nativeH
            );
        }
    }

    function scan(rootEl, runPostTasks = true) {
        if (!rootEl) return 0;

        const addFunds = isAddFundsPage();
        const showAny = anyShow();
        const shouldHideOrig = showAny && (
            settings.originalMode === 'off' ||
            settings.originalMode === 'tooltip' ||
            !activeAlwaysOrder.length
        );

        if ((addFunds || isAccountPage()) && rootEl.querySelector) {
            const accBalEl = rootEl.querySelector('.accountRow.accountBalance .accountData.price');
            if (accBalEl) {
                const p = parseAllPrices(accBalEl.textContent || '');
                if (p.length) saveCachedWallet({ v: p[0].v, cur: p[0].cur });
            }
        }

        const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const p = node.parentElement;
                if (!p || SKIP_TAGS.has(p.tagName) || p.isContentEditable) return NodeFilter.FILTER_REJECT;
                if (isAriaDiscountLabel(p) || isOwnNode(p) || isInsideOwnContainer(p)) return NodeFilter.FILTER_REJECT;
                const val = node.nodeValue;
                const isPrice = hasCurrencySymbol(val);
                const hasPct = showAny && !isPrice && typeof val === 'string' && val.length <= 20 && val.indexOf('%') !== -1;
                if (!isPrice && !hasPct) return NodeFilter.FILTER_SKIP;
                if (p.dataset) {
                    if (hasPct) {
                        return p.dataset.uah2rubDiscChecked === '1' ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_ACCEPT;
                    }
                    if (p.dataset.uah2rubSkip === '1') return NodeFilter.FILTER_REJECT;
                    if (p.dataset.uah2rub && isProcessed(p)) return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        // ФАЗА 1 (ЧТЕНИЕ)
        const jobs = [];
        const seenDiscEls = new Set();
        while (walker.nextNode()) {
            const node = walker.currentNode;
            const el = node.parentElement;
            if (!el || !node.isConnected) continue;

            const isPrice = hasCurrencySymbol(node.nodeValue);

            // Маркировка всех скидок (-10%, -91%), включая разбитые React-узлы, и снятие диагональной палочки
            if (!isPrice) {
                const discTarget = resolveDiscountPctTarget(node);
                if (!discTarget) continue;
                const targetEl = discTarget.el;
                if (seenDiscEls.has(targetEl)) continue;
                if (targetEl.dataset && targetEl.dataset.uah2rubDiscChecked === '1') continue;
                seenDiscEls.add(targetEl);

                const rawTrim = discTarget.text;
                const discNum = parseInt(rawTrim.replace(/[^\d]/g, ''), 10) || 0;
                if (discNum <= 0 || discNum > 100) continue;

                const strikeInfo = findDiscountStrikeInfo(targetEl, rawTrim);
                const needsClean = strikeInfo.hasStrike || !!targetEl.closest('.bundle_base_discount');
                jobs.push({ kind: 'discPct', el: targetEl, rawTrim, strikeInfo, needsClean });
                continue;
            }

            const walletEl = findWalletElement(el);
            if (walletEl) {
                const wp = parseAllPrices(node.nodeValue);
                if (wp.length) {
                    const full = wp.length === 1 && isFullPriceElement(el, wp[0]);
                    jobs.push({ kind: 'wallet', node, el, walletEl, matches: wp, full, isReact: full && isReactElement(el) });
                }
                continue;
            }

            if (!showAny) continue;

            if (addFunds) {
                if (el.closest('.addfunds_area_purchase_game h2, .addfunds_area_purchase_game h3, .addfunds_area_purchase_game p')) {
                    jobs.push({ kind: 'skip', el });
                    continue;
                }
                if (el.closest('.addfunds_area_purchase_game h1')) {
                    const hMatches = parseAllPrices(node.nodeValue);
                    if (hMatches.length) jobs.push({ kind: 'afHeading', node, el, matches: hMatches });
                    continue;
                }
                const afPriceBox = el.closest('.addfunds_area_purchase_game .price, .game_purchase_price.price');
                if (afPriceBox) {
                    const row = afPriceBox.closest('.addfunds_area_purchase_game, .game_purchase_action_bg');
                    const hasInput = !!(row && row.querySelector('input'));
                    jobs.push({ kind: 'afPrice', el, afPriceBox, hasInput, matches: hasInput ? [] : parseAllPrices(node.nodeValue) });
                    continue;
                }
            }

            const matches = parseAllPrices(node.nodeValue);
            if (!matches.length) continue;

            const full = matches.length === 1 && isFullPriceElement(el, matches[0]);
            const isReact = full && isReactElement(el);
            const origInfo = getOriginalPriceInfo(el);

            let keepHBox = null;
            let nativeH = 0;
            if (origInfo.isOrig && shouldHideOrig) {
                keepHBox = findKeepHeightBox(el, el, true);
                if (keepHBox) nativeH = measureKeepHeight(keepHBox);
            }

            jobs.push({
                kind: full ? (isReact ? 'reactFull' : 'full') : 'mixed',
                node,
                el,
                matches,
                isOrig: origInfo.isOrig,
                strikeNode: origInfo.strikeNode,
                keepHBox,
                nativeH
            });
        }

        // ФАЗА 2 (ЗАПИСЬ)
        if (jobs.length) {
            mutateDom(() => {
                for (let i = 0; i < jobs.length; i++) {
                    const job = jobs[i];
                    if (!job.el || !job.el.isConnected) continue;

                    if (job.kind === 'discPct') {
                        markOwnMutated(job.el);
                        job.el.dataset.uah2rubDisc = '1';
                        job.el.dataset.uah2rubDiscText = job.rawTrim;
                        job.el.dataset.uah2rubDiscChecked = '1';
                        if (job.needsClean) applyDiscountStrikeRemovalUnsafe(job.el, job.strikeInfo);
                        continue;
                    }

                    if (job.kind === 'skip') {
                        job.el.dataset.uah2rubSkip = '1';
                        continue;
                    }

                    if (job.kind === 'wallet') {
                        if (!job.node.isConnected) continue;
                        const m = job.matches[0];
                        job.walletEl.dataset.uah2rubWallet = String(m.v);
                        job.walletEl.dataset.uah2rubWalletCur = m.cur;
                        saveCachedWallet({ v: m.v, cur: m.cur });

                        if (job.full && !job.isReact) {
                            job.el.dataset.uah2rubWalletPrice = '1';
                            fillPrice(job.el, m.v, m.num, m.cur, m.before, false, null);
                        } else if (!(job.node.nextSibling && job.node.nextSibling.nodeType === 1 && job.node.nextSibling.classList.contains(HOST_CLASS))) {
                            markOwnMutated(job.node);
                            markOwnMutated(job.el);
                            const origText = job.node.nodeValue;
                            const host = document.createElement('span');
                            host.className = HOST_CLASS;
                            const wrap = document.createElement('span');
                            wrap.className = WRAP_CLASS;
                            wrap.dataset.uah2rubWalletPrice = '1';
                            if (job.full) wrap.dataset.uah2rubReactFull = '1';
                            host.appendChild(wrap);
                            const suffix = origText.slice(m.end);
                            if (suffix) host.appendChild(document.createTextNode(suffix));
                            job.node.nodeValue = origText.slice(0, m.index);
                            job.node.after(host);
                            fillPrice(wrap, m.v, m.num, m.cur, m.before, false, null);
                        }
                        continue;
                    }

                    if (job.kind === 'afHeading') {
                        mountPriceWraps(job.node, job.matches, true, false, null);
                        continue;
                    }

                    if (job.kind === 'afPrice') {
                        job.el.dataset.uah2rubSkip = '1';
                        if (job.hasInput || !job.matches.length) continue;
                        if (!job.afPriceBox.nextElementSibling || !job.afPriceBox.nextElementSibling.classList.contains(AF_BADGE_CLS)) {
                            const p = job.matches[0];
                            const badge = document.createElement('span');
                            badge.className = AF_BADGE_CLS;
                            badge.dataset.uah2rubAf = '1';
                            job.afPriceBox.after(badge);
                            fillPrice(badge, p.v, p.num, p.cur, p.before, false, null);
                        }
                        continue;
                    }

                    if (job.kind === 'full') {
                        const p = job.matches[0];
                        fillPrice(job.el, p.v, p.num, p.cur, p.before, job.isOrig, job.strikeNode, job.keepHBox, job.nativeH);
                        continue;
                    }

                    if (job.kind === 'reactFull') {
                        if (!job.node.isConnected) continue;
                        if (job.node.nextSibling && job.node.nextSibling.nodeType === 1 && job.node.nextSibling.classList.contains(HOST_CLASS)) continue;
                        markOwnMutated(job.node);
                        markOwnMutated(job.el);
                        const p = job.matches[0];
                        const host = document.createElement('span');
                        host.className = HOST_CLASS;
                        const wrap = document.createElement('span');
                        wrap.className = WRAP_CLASS;
                        wrap.dataset.uah2rubReactFull = '1';
                        host.appendChild(wrap);
                        job.node.nodeValue = '';
                        job.node.after(host);
                        fillPrice(wrap, p.v, p.num, p.cur, p.before, job.isOrig, job.strikeNode, job.keepHBox, job.nativeH);
                        continue;
                    }

                    if (job.kind === 'mixed') {
                        mountPriceWraps(job.node, job.matches, false, job.isOrig, job.strikeNode, job.keepHBox, job.nativeH);
                    }
                }
            });
        }

        if (runPostTasks) {
            if (jobs.length) {
                syncTooltipHosts();
                alignOriginalPriceColumns(false);
                syncKeepHeights();
            }
            if (addFunds) cleanupAddFundsCustomRows();
            if (isCartPage()) updateCartHelper(false);
        }
        return jobs.length;
    }

    /* ================= НАБЛЮДАТЕЛЬ ЗА DOM ================= */
    const queue = new Set();
    let timer = 0;

    function hasQueuedAncestor(el, set) {
        let cur = el.parentElement;
        while (cur) {
            if (set.has(cur)) return true;
            cur = cur.parentElement;
        }
        return false;
    }

    function enqueue(el) {
        if (!el || el.nodeType !== 1 || SKIP_TAGS.has(el.tagName) || isOwnNode(el) || isInsideOwnContainer(el) || isAriaDiscountLabel(el)) return;
        if (queue.has(el) || hasQueuedAncestor(el, queue)) return;
        queue.add(el);
    }

    function flush() {
        timer = 0;
        if ((location.pathname + location.search) !== lastRouteKey) handleRouteChange();
        if (activeTipHost && !activeTipHost.isConnected) hideOriginalTooltip();
        if (activeOverlay && !activeOverlay.el.isConnected) clearActiveOverlay();
        if (!queue.size) return;
        const rootSet = new Set(queue);
        queue.clear();
        let processed = 0;
        for (const r of rootSet) {
            if (!r.isConnected || hasQueuedAncestor(r, rootSet)) continue;
            processed += scan(r, false);
        }
        if (processed > 0) {
            syncTooltipHosts();
            alignOriginalPriceColumns(false);
            syncKeepHeights();
        }
        if (isAddFundsPage()) cleanupAddFundsCustomRows();
        if (isCartPage()) updateCartHelper(false);
    }

    function handleMutations(muts, captureSeq = 0) {
        if (muteDepth > 0 || !muts || !muts.length) return;
        if ((location.pathname + location.search) !== lastRouteKey) handleRouteChange();

        const seq = typeof captureSeq === 'number' ? captureSeq : 0;
        const isOwnRecent = node => seq > 0 && node && (ownMutatedAt.get(node) || 0) >= seq;
        const showAny = anyShow();

        const hostsToRemove = [];
        const elsToClear = [];
        const discElsToRecheck = [];
        const origClassesToReset = [];
        let sawExternalCartMutation = false;
        let sawAddFundsInput = false;
        const addFunds = isAddFundsPage();

        for (let i = 0; i < muts.length; i++) {
            const m = muts[i];

            if (m.type === 'characterData') {
                const t = m.target;
                const el = t.parentElement;
                if (!el || SKIP_TAGS.has(el.tagName) || el.isContentEditable) continue;
                if (isAriaDiscountLabel(el) || isOwnNode(el) || isInsideOwnContainer(el)) continue;
                if (isOwnRecent(t) || isOwnRecent(el)) continue;
                if (el.dataset && el.dataset.uah2rubSkip === '1') continue;

                sawExternalCartMutation = true;
                if (t.nextSibling && t.nextSibling.nodeType === 1 && t.nextSibling.classList.contains(HOST_CLASS)) {
                    hostsToRemove.push(t.nextSibling);
                    origClassesToReset.push(el);
                }
                if (el.dataset && el.dataset.uah2rub) elsToClear.push(el);
                const discEl = el.closest ? el.closest('[data-uah2rub-disc-checked="1"]') : null;
                if (discEl) discElsToRecheck.push(discEl);
                const val = t.nodeValue || '';
                if (
                    hasCurrencySymbol(val) ||
                    (showAny && (
                        (val.length <= 20 && val.indexOf('%') !== -1) ||
                        (el.textContent && el.textContent.length <= 16 && el.textContent.indexOf('%') !== -1)
                    ))
                ) {
                    enqueue(discEl || el);
                }
                continue;
            }

            const target = m.target;
            if (!target || target.nodeType !== 1 || SKIP_TAGS.has(target.tagName)) continue;
            if (isAriaDiscountLabel(target) || isOwnNode(target) || isInsideOwnContainer(target)) continue;
            if (isOwnRecent(target)) continue;

            sawExternalCartMutation = true;

            if (m.removedNodes.length) {
                let removedText = false;
                let removedHost = false;
                for (let r = 0; r < m.removedNodes.length; r++) {
                    const rn = m.removedNodes[r];
                    if (rn.nodeType === 3) {
                        removedText = true;
                    } else if (rn.nodeType === 1 && rn.classList && rn.classList.contains(HOST_CLASS)) {
                        hostsToRemove.push(rn);
                        removedHost = true;
                    }
                }
                if (removedText && m.nextSibling && m.nextSibling.nodeType === 1 && m.nextSibling.classList.contains(HOST_CLASS)) {
                    hostsToRemove.push(m.nextSibling);
                    removedHost = true;
                }
                if (removedHost) origClassesToReset.push(target);
            }

            if (target.dataset && target.dataset.uah2rubSrc && target.dataset.uah2rubSkip !== '1') {
                const curText = (target.textContent || '').trim();
                const hasNewPrice = hasCurrencySymbol(curText);
                const isPlain = target.dataset.uah2rubPlain === '1';
                const lostOwnMarkup = !isPlain && !target.querySelector('.' + ITEM_CLASS);
                const plainChanged = isPlain && curText !== formatOriginalText(
                    target.dataset.uah2rubSrc,
                    target.dataset.uah2rubCur || 'RUB',
                    target.dataset.uah2rubBefore === '1'
                ).trim();
                if ((!isPlain && (hasNewPrice || lostOwnMarkup)) || plainChanged) {
                    elsToClear.push(target);
                    if (hasNewPrice) enqueue(target);
                }
            }

            for (let j = 0; j < m.addedNodes.length; j++) {
                const n = m.addedNodes[j];
                if (isOwnNode(n)) continue;
                if (n.nodeType === 1) {
                    if (addFunds && (n.tagName === 'INPUT' || (n.querySelector && n.querySelector('input')))) {
                        sawAddFundsInput = true;
                    }
                    if (SKIP_TAGS.has(n.tagName) || isInsideOwnContainer(n) || isAriaDiscountLabel(n)) continue;
                    const txt = n.textContent;
                    if (txt && (HAS_CUR_SYM_RE.test(txt) || (showAny && txt.indexOf('%') !== -1 && HAS_DISC_PCT_RE.test(txt)))) {
                        enqueue(n);
                    }
                } else if (n.nodeType === 3 && n.parentElement) {
                    const p = n.parentElement;
                    if (SKIP_TAGS.has(p.tagName) || p.isContentEditable) continue;
                    if (isAriaDiscountLabel(p) || isOwnNode(p) || isInsideOwnContainer(p)) continue;
                    if (p.dataset && p.dataset.uah2rubSkip === '1') continue;
                    if (hasCurrencySymbol(n.nodeValue)) {
                        if (p.dataset && p.dataset.uah2rub) elsToClear.push(p);
                        enqueue(p);
                    } else if (showAny && n.nodeValue && n.nodeValue.length <= 20 && n.nodeValue.indexOf('%') !== -1) {
                        const discTarget = resolveDiscountPctTarget(n);
                        if (discTarget) {
                            if (discTarget.el.dataset && discTarget.el.dataset.uah2rubDiscChecked === '1') {
                                discElsToRecheck.push(discTarget.el);
                            }
                            enqueue(discTarget.el);
                        }
                    }
                }
            }
        }

        if (activeTipHost && !activeTipHost.isConnected) hideOriginalTooltip();
        if (activeOverlay && !activeOverlay.el.isConnected) clearActiveOverlay();

        if (hostsToRemove.length || elsToClear.length || origClassesToReset.length || discElsToRecheck.length) {
            mutateDom(() => {
                for (let i = 0; i < hostsToRemove.length; i++) {
                    const h = hostsToRemove[i];
                    h.querySelectorAll('.' + WRAP_CLASS).forEach(w => {
                        releaseStrikeNodeUnsafe(w);
                        releaseKeepHeightUnsafe(w);
                        unobserveHiddenOrig(w);
                        stackPairMap.delete(w);
                        pairedFinalMap.delete(w);
                    });
                    if (h.isConnected) h.remove();
                }
                for (let i = 0; i < origClassesToReset.length; i++) {
                    const o = origClassesToReset[i];
                    releaseStrikeNodeUnsafe(o);
                    releaseKeepHeightUnsafe(o);
                    unobserveHiddenOrig(o);
                    stackPairMap.delete(o);
                    pairedFinalMap.delete(o);
                    o.classList.remove(
                        ORIG_CLASS, NOSTRIKE_CLS, ORIG_HIDDEN_CLS, WALLET_CLS,
                        ALIGN_ORIG_CLS, ALIGN_FINAL_CLS, INLINE_ORIG_CLS,
                        STACK_ORIG_CLS, STACK_FINAL_CLS
                    );
                    delete o.dataset.uah2rubAlignKey;
                }
                for (let i = 0; i < elsToClear.length; i++) {
                    clearPriceMarkersUnsafe(elsToClear[i]);
                }
                for (let i = 0; i < discElsToRecheck.length; i++) {
                    const d = discElsToRecheck[i];
                    delete d.dataset.uah2rubDiscChecked;
                    delete d.dataset.uah2rubDisc;
                    delete d.dataset.uah2rubDiscText;
                    delete d.dataset.uah2rubDiscNostrike;
                    delete d.dataset.uah2rubDiscNobg;
                    d.classList.remove(NOSTRIKE_CLS, NOSTRIKE_BG_CLS);
                    d.querySelectorAll('[data-uah2rub-disc-strike-child="1"]').forEach(ch => {
                        ch.classList.remove(STRIKE_CHILD_CLS);
                        delete ch.dataset.uah2rubDiscStrikeChild;
                    });
                }
            });
        }

        if (sawAddFundsInput) cleanupAddFundsCustomRows();

        if (queue.size && !timer) {
            timer = setTimeout(flush, DEBOUNCE_MS);
        } else if (!timer && sawExternalCartMutation && isCartPage()) {
            scheduleCartCheck();
        }
    }

    const observer = new MutationObserver(muts => handleMutations(muts, 0));

    /* ================= КУРСЫ ВАЛЮТ (20 ВАЛЮТ ЗА 1 RUB) ================= */
    function isValidRate(v) {
        return typeof v === 'number' && isFinite(v) && v >= MIN_RATE && v <= MAX_RATE;
    }

    function isCoreRatesComplete(r) {
        return !!r && typeof r === 'object' &&
            isValidRate(+r.UAH) && isValidRate(+r.KZT) && isValidRate(+r.USD) && isValidRate(+r.EUR);
    }

    function normalizeRates(r) {
        const out = {};
        for (let i = 0; i < NON_RUB_CODES.length; i++) {
            const c = NON_RUB_CODES[i];
            out[c] = r && isValidRate(+r[c]) ? +r[c] : 0;
        }
        return out;
    }

    function fillMissingWithDefaults(r, expCache) {
        const out = {};
        for (let i = 0; i < NON_RUB_CODES.length; i++) {
            const c = NON_RUB_CODES[i];
            out[c] = (r && r[c]) || (expCache && expCache[c]) || DEFAULT_RATES[c];
        }
        return out;
    }

    function getCacheObj() {
        const c = safeGetValue(CACHE_KEY, null);
        return c && typeof c === 'object' ? c : null;
    }

    function cachedRates(ignoreTtl = false) {
        const c = getCacheObj();
        if (!c || !c.rates) return normalizeRates(null);
        if (!ignoreTtl) {
            const now = Date.now();
            if (typeof c.t !== 'number' || !isFinite(c.t) || c.t > now + 60000 || (now - c.t) >= getRateTtlMs()) {
                return normalizeRates(null);
            }
        }
        return normalizeRates(c.rates);
    }

    function isInFailBackoff() {
        const t = safeGetValue(FAIL_KEY, 0);
        if (typeof t !== 'number' || !isFinite(t) || t <= 0) return false;
        const age = Date.now() - t;
        return age >= 0 && age < FAIL_BACKOFF_MS;
    }

    function computeEffectiveRates() {
        return fillMissingWithDefaults(cachedRates(true), null);
    }

    function trySource(i, done, partial = normalizeRates(null)) {
        if (i >= RATE_SOURCES.length || typeof GM_xmlhttpRequest !== 'function') {
            safeSetValue(FAIL_KEY, Date.now());
            done(fillMissingWithDefaults(partial, cachedRates(true)), false);
            return;
        }

        const src = RATE_SOURCES[i];
        let settled = false;
        let activeReq = null;

        const fallbackNext = nextPartial => {
            if (settled) return;
            settled = true;
            clearTimeout(watchdog);
            trySource(i + 1, done, nextPartial);
        };

        const watchdog = setTimeout(() => {
            try { if (activeReq && typeof activeReq.abort === 'function') activeReq.abort(); } catch (e) {}
            fallbackNext(partial);
        }, NET_WATCHDOG_MS);

        try {
            activeReq = GM_xmlhttpRequest({
                method: 'GET',
                url: src.url,
                anonymous: true,
                responseType: 'json',
                timeout: NET_TIMEOUT_MS,
                onload(res) {
                    if (settled) return;
                    let picked = null;
                    if (res.status >= 200 && res.status < 300) {
                        try {
                            let json = res.response;
                            if (typeof json === 'string') json = JSON.parse(json);
                            else if (!json && typeof res.responseText === 'string') json = JSON.parse(res.responseText);
                            picked = src.pick(json);
                        } catch (e) {}
                    }

                    const norm = normalizeRates(picked);
                    const merged = {};
                    for (let k = 0; k < NON_RUB_CODES.length; k++) {
                        const c = NON_RUB_CODES[k];
                        merged[c] = partial[c] || norm[c];
                    }

                    if (isCoreRatesComplete(merged)) {
                        settled = true;
                        clearTimeout(watchdog);
                        const filled = fillMissingWithDefaults(merged, cachedRates(true));
                        safeSetValue(CACHE_KEY, { t: Date.now(), rates: filled });
                        safeSetValue(FAIL_KEY, 0);
                        done(filled, true);
                    } else {
                        fallbackNext(merged);
                    }
                },
                onerror() { fallbackNext(partial); },
                ontimeout() { fallbackNext(partial); },
                onabort() { fallbackNext(partial); }
            });
        } catch (e) {
            fallbackNext(partial);
        }
    }

    function fetchRates(force, done) {
        if (!force && !settings.autoUpdateRates) {
            done(computeEffectiveRates(), false);
            return;
        }
        const cache = cachedRates(false);
        if (!force && isCoreRatesComplete(cache)) {
            done(fillMissingWithDefaults(cache, null), false);
            return;
        }
        if (!force && isInFailBackoff()) {
            done(computeEffectiveRates(), false);
            return;
        }

        rateFetchWaiters.push(done);
        if (isFetchingRates) return;

        isFetchingRates = true;
        if (uiRefreshBtn) uiRefreshBtn.classList.add('loading');

        trySource(0, (fetched, fromNet) => {
            isFetchingRates = false;
            if (uiRefreshBtn) uiRefreshBtn.classList.remove('loading');
            const resolved = fillMissingWithDefaults(fetched, null);
            const waiters = rateFetchWaiters;
            rateFetchWaiters = [];
            for (let i = 0; i < waiters.length; i++) {
                try { waiters[i](resolved, fromNet); } catch (e) {}
            }
        });
    }

    function handleFetchedRates(r, ok) {
        if (!ok) return;
        if (!sameRates(rates, r)) {
            rates = r;
            applyDOMUpdate(false, false);
        } else {
            updateMenuUI();
        }
    }

    /* ================= ДЕЙСТВИЯ ПОЛЬЗОВАТЕЛЯ ================= */
    function applyDOMUpdate(needsScan, updateTamperMenu) {
        refreshAll(updateTamperMenu);
        if (needsScan && anyShow()) scan(document.body);
    }

    function toggleCurrency(cur) {
        if (!(cur in CUR_INFO)) return;
        const wasAny = anyShow();
        show[cur] = !show[cur];
        saveShow();
        syncActiveCurrencyLists();
        applyDOMUpdate(!wasAny && anyShow(), true);
    }

    function toggleStoreCurrencyInList(cur) {
        if (!(cur in CUR_INFO)) return;
        const wasAny = anyShow();
        const nextStore = Object.assign({}, settings.storeCurrencies);
        const enabling = !nextStore[cur];
        nextStore[cur] = enabling;

        if (enabling) {
            show[cur] = true;
            saveShow();
        }

        settings = Object.assign({}, settings, { storeCurrencies: nextStore });
        saveSettings();
        syncActiveCurrencyLists();
        applyDOMUpdate(!wasAny && anyShow(), true);
    }

    function setCurrencyOrder(nextOrder) {
        const clean = normalizeOrder(nextOrder);
        if (sameOrder(currencyOrder, clean)) return;
        currencyOrder = clean;
        saveOrder(ORDER_KEY, currencyOrder);
        applyDOMUpdate(false, true);
    }

    function setConverterOrder(nextOrder) {
        const clean = normalizeOrder(nextOrder);
        if (sameOrder(converterOrder, clean)) return;
        converterOrder = clean;
        saveOrder(CONV_ORDER_KEY, converterOrder);
        updateMenuUI();
    }

    function applyButtonOpacity(pct = settings.btnOpacity) {
        if (!uiRoot) return;
        uiRoot.style.setProperty('--sp-btn-opacity', String(clampOpacity(pct) / 100));
    }

    function updateSettings(patch) {
        const prev = settings;
        const next = Object.assign({}, settings, patch);
        if (sameSettings(prev, next)) return;

        const wasAny = anyShow();
        const storeListChanged = !sameAllMap(prev.storeCurrencies, next.storeCurrencies);
        settings = next;
        saveSettings();
        syncActiveCurrencyLists();

        if (isOnlyUiSettingChange(prev, next)) {
            if (!sameAllMap(prev.bannerCurrencies, next.bannerCurrencies)) {
                hideOriginalTooltip();
                updateMenuUI();
            }
            if (prev.btnOpacity !== next.btnOpacity) {
                applyButtonOpacity(next.btnOpacity);
                updateMenuUI();
            }
            if (
                prev.converterSection !== next.converterSection ||
                prev.autoClearConverter !== next.autoClearConverter ||
                !sameAllMap(prev.converterCurrencies, next.converterCurrencies)
            ) {
                if (!next.converterSection && pickerMode === 'converter') setPickerMode(null);
                else updateMenuUI();
            }
            if (prev.autoUpdateRates !== next.autoUpdateRates || prev.rateTtlHours !== next.rateTtlHours) {
                updateMenuUI();
                if (next.autoUpdateRates) fetchRates(false, handleFetchedRates);
            }
            return;
        }
        applyDOMUpdate(!wasAny && anyShow(), storeListChanged);
    }

    /* ================= ЕДИНОЕ МЕНЮ В СТИЛЕ STEAM ================= */
    function registerMenuCategory(def) {
        menuCategories.push(def);
        menuCategories.sort((a, b) => a.order - b.order);
    }

    function setPickerMode(mode, silent = false) {
        const nextMode = (mode === 'store' || (mode === 'converter' && settings.converterSection)) && isMenuOpen
            ? mode
            : null;
        if (nextMode === pickerMode) return;

        pickerMode = nextMode;
        if (!uiRoot) return;
        uiRoot.classList.toggle('sp-picker-open', !!pickerMode);
        if (uiPickerTitle && pickerMode) {
            uiPickerTitle.textContent = pickerMode === 'store' ? 'Валюты для цен' : 'Валюты конвертера';
        }
        if (!silent) updateMenuUI();
    }

    function setMenuOpen(open) {
        const wasOpen = isMenuOpen;
        isMenuOpen = !!open;
        if (!uiRoot) return;
        if (!isMenuOpen) {
            setPickerMode(null, true);
            if (wasOpen && settings.autoClearConverter && typeof clearConverterValues === 'function') {
                clearConverterValues();
            }
        }
        uiRoot.classList.toggle('sp-open', isMenuOpen);
        uiRoot.classList.remove('sp-preview-op');
        if (uiTrigger) uiTrigger.setAttribute('aria-expanded', isMenuOpen ? 'true' : 'false');
        if (isMenuOpen) updateMenuUI();
    }

    function setUpdateStatus(text) {
        if (uiStatusText) uiStatusText.textContent = text;
    }

    function getDefaultStatusText() {
        const c = getCacheObj();
        return (c && typeof c.t === 'number' && isFinite(c.t))
            ? 'Обновлено: ' + formatFullDateTime(c.t)
            : 'Курс по умолчанию';
    }

    function updateMenuUI() {
        if (!uiRoot) return;
        applyButtonOpacity(settings.btnOpacity);
        if (uiTrigger) uiTrigger.classList.toggle('sp-paused', !anyShow());
        if (!isMenuOpen) return;

        if (pickerMode === 'converter' && !settings.converterSection) {
            pickerMode = null;
            uiRoot.classList.remove('sp-picker-open');
        }

        for (let i = 0; i < menuCategories.length; i++) {
            menuCategories[i].update();
        }
        if (typeof updatePickerUI === 'function') updatePickerUI();

        if (uiStatusDot) uiStatusDot.classList.toggle('off', !settings.autoUpdateRates);
        setUpdateStatus(getDefaultStatusText());
    }

    function buildCurrencyPicker() {
        const picker = document.createElement('div');
        picker.className = 'sp-picker';
        picker.setAttribute('role', 'dialog');
        picker.setAttribute('aria-label', 'Выбор валют');

        const topBar = document.createElement('div');
        topBar.className = 'sp-top-bar';

        const head = document.createElement('div');
        head.className = 'sp-head';

        uiPickerTitle = document.createElement('span');
        uiPickerTitle.className = 'sp-head-title';
        uiPickerTitle.textContent = 'Выбор валют';

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'sp-close';
        closeBtn.setAttribute('aria-label', 'Закрыть');
        closeBtn.append(createSvg(ICON_CLOSE));
        closeBtn.addEventListener('click', () => setPickerMode(null));

        head.append(uiPickerTitle, closeBtn);

        const list = document.createElement('div');
        list.className = 'sp-picker-list sp-scroll';

        const rows = {};
        CURRENCIES_LIST.slice().sort((a, b) => a.name.localeCompare(b.name, 'ru')).forEach(item => {
            const row = document.createElement('div');
            row.className = 'sp-pick-row';
            row.setAttribute('role', 'checkbox');
            row.tabIndex = 0;

            const chk = document.createElement('span');
            chk.className = 'sp-pick-chk';
            chk.append(createSvg(ICON_CHECK));

            const code = document.createElement('span');
            code.className = 'sp-pick-code';
            code.textContent = item.code;

            const name = document.createElement('span');
            name.className = 'sp-pick-name';
            name.textContent = item.name;

            const toggle = () => {
                if (pickerMode === 'store') {
                    toggleStoreCurrencyInList(item.code);
                } else if (pickerMode === 'converter') {
                    const nextMap = Object.assign({}, settings.converterCurrencies);
                    nextMap[item.code] = !nextMap[item.code];
                    updateSettings({ converterCurrencies: nextMap });
                }
            };

            row.addEventListener('click', toggle);
            row.addEventListener('keydown', ev => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    toggle();
                }
            });

            row.append(chk, flagSpan(item.flag), code, name);
            list.append(row);
            rows[item.code] = row;
        });

        picker.append(topBar, head, list);

        updatePickerUI = () => {
            const activeMap = pickerMode === 'store' ? settings.storeCurrencies : settings.converterCurrencies;
            for (let i = 0; i < ALL_CODES.length; i++) {
                const code = ALL_CODES[i];
                const row = rows[code];
                if (!row) continue;
                const on = !!activeMap[code];
                row.classList.toggle('checked', on);
                row.setAttribute('aria-checked', on ? 'true' : 'false');
            }
        };

        return picker;
    }

    function buildSteamMenu() {
        if (document.getElementById(PANEL_ID)) return;

        mutateDom(() => {
            uiRoot = document.createElement('div');
            uiRoot.id = PANEL_ID;
            applyButtonOpacity(settings.btnOpacity);

            const drawer = document.createElement('div');
            drawer.className = 'sp-drawer';
            drawer.setAttribute('role', 'dialog');
            drawer.setAttribute('aria-label', 'Настройки ' + APP_NAME);

            const topBar = document.createElement('div');
            topBar.className = 'sp-top-bar';

            const head = document.createElement('div');
            head.className = 'sp-head';

            const headLeft = document.createElement('div');
            headLeft.className = 'sp-head-left';

            const brandMark = document.createElement('span');
            brandMark.className = 'sp-brand-mark';
            brandMark.append(createSvg(ICON_SLIDERS));

            const headTitle = document.createElement('span');
            headTitle.className = 'sp-head-title';
            headTitle.textContent = APP_NAME;

            headLeft.append(brandMark, headTitle);

            const closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'sp-close';
            closeBtn.setAttribute('aria-label', 'Закрыть');
            closeBtn.append(createSvg(ICON_CLOSE));
            closeBtn.addEventListener('click', () => setMenuOpen(false));

            head.append(headLeft, closeBtn);

            const body = document.createElement('div');
            body.className = 'sp-body sp-scroll';

            menuCategories.forEach(cat => {
                const catEl = document.createElement('section');
                catEl.className = 'sp-cat';

                const catTitle = document.createElement('h5');
                catTitle.className = 'sp-cat-title';
                catTitle.textContent = cat.title;

                const card = document.createElement('div');
                card.className = 'sp-card';

                cat.render(card);
                catEl.append(catTitle, card);
                body.append(catEl);
                categoryEls[cat.id] = catEl;
            });

            drawer.append(topBar, head, body);

            uiTrigger = document.createElement('button');
            uiTrigger.type = 'button';
            uiTrigger.className = 'sp-trigger';
            uiTrigger.setAttribute('aria-label', 'Меню ' + APP_NAME);
            uiTrigger.setAttribute('aria-expanded', 'false');
            uiTrigger.append(createSvg(ICON_SLIDERS, 'sp-trigger-ico'));
            uiTrigger.addEventListener('click', ev => {
                ev.preventDefault();
                ev.stopPropagation();
                setMenuOpen(!isMenuOpen);
            });

            uiRoot.append(buildCurrencyPicker(), drawer, uiTrigger);
            document.body.appendChild(uiRoot);
        });

        document.addEventListener('click', ev => {
            if (isMenuOpen && uiRoot && !uiRoot.contains(ev.target)) setMenuOpen(false);
        });
        document.addEventListener('keydown', ev => {
            if (ev.key !== 'Escape') return;
            if (pickerMode) setPickerMode(null);
            else if (isMenuOpen) setMenuOpen(false);
        });

        updateMenuUI();
    }

    function createToggleRow(titleText, onClick) {
        const row = document.createElement('div');
        row.className = 'sp-row';
        row.addEventListener('click', onClick);

        const title = document.createElement('span');
        title.className = 'sp-row-name';
        title.textContent = titleText;

        const sw = document.createElement('div');
        sw.className = 'sp-switch';

        row.append(title, sw);
        return row;
    }

    function bindVerticalDrag(handle, row, cur, getOrder, rowsMap, syncDom, onCommit) {
        handle.addEventListener('click', ev => ev.stopPropagation());
        handle.addEventListener('pointerdown', ev => {
            if (ev.button !== 0) return;
            ev.preventDefault();
            ev.stopPropagation();

            let draftOrder = getOrder().slice();
            let moved = false;
            let ended = false;
            row.classList.add('sp-dragging');

            const onMove = moveEv => {
                if (ended) return;
                const y = moveEv.clientY;
                const idx = draftOrder.indexOf(cur);
                if (idx === -1) return;

                for (let k = 0; k < draftOrder.length; k++) {
                    if (k === idx) continue;
                    const otherEl = rowsMap[draftOrder[k]];
                    if (!otherEl || otherEl.classList.contains('hidden')) continue;
                    const rect = otherEl.getBoundingClientRect();
                    if (rect.height === 0) continue;
                    const mid = rect.top + rect.height / 2;

                    if ((k < idx && y < mid) || (k > idx && y > mid)) {
                        draftOrder.splice(idx, 1);
                        draftOrder.splice(k, 0, cur);
                        moved = true;
                        syncDom(draftOrder);
                        break;
                    }
                }
            };

            const onUp = () => {
                if (ended) return;
                ended = true;
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', onUp);
                window.removeEventListener('pointercancel', onUp);
                window.removeEventListener('blur', onUp);
                document.removeEventListener('visibilitychange', onUp);
                row.classList.remove('sp-dragging');

                const blockClick = clickEv => {
                    clickEv.stopPropagation();
                    clickEv.preventDefault();
                };
                window.addEventListener('click', blockClick, true);
                setTimeout(() => window.removeEventListener('click', blockClick, true), 30);

                if (moved) onCommit(draftOrder);
            };

            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
            window.addEventListener('pointercancel', onUp);
            window.addEventListener('blur', onUp);
            document.addEventListener('visibilitychange', onUp);
        });
    }

    /* ================= КАТЕГОРИИ МЕНЮ ================= */

    // 1. Валюты + [Добавить валюту | Обновить курс] + Автообновление курса + статус обновления
    (function registerCurrenciesCategory() {
        let listEl = null;
        let addBtn = null;
        const curRows = {};
        const rateEls = {};
        let autoRow = null;
        let inpBox = null;
        let rateHoursInp = null;

        function syncRowOrderInDom(orderArr) {
            syncChildrenOrder(listEl, orderArr, curRows);
        }

        registerMenuCategory({
            id: 'currencies',
            title: 'Валюты',
            order: 10,
            render(card) {
                listEl = document.createElement('div');
                listEl.className = 'sp-cur-list sp-scroll';

                CURRENCIES_LIST.forEach(item => {
                    const cur = item.code;
                    const row = document.createElement('div');
                    row.className = 'sp-row sp-cur-row';
                    row.addEventListener('click', () => toggleCurrency(cur));

                    const left = document.createElement('div');
                    left.className = 'sp-row-left';

                    const handle = document.createElement('span');
                    handle.className = 'sp-drag';
                    handle.append(createSvg(ICON_GRIP, '', '7 2 10 20'));
                    bindVerticalDrag(
                        handle, row, cur,
                        () => currencyOrder, curRows, syncRowOrderInDom,
                        setCurrencyOrder
                    );

                    const code = document.createElement('span');
                    code.className = 'sp-row-name sp-cur-code';
                    code.textContent = cur;

                    const rateSpan = document.createElement('span');
                    rateSpan.className = 'sp-cur-rate';

                    left.append(handle, flagSpan(item.flag), code, rateSpan);

                    const sw = document.createElement('div');
                    sw.className = 'sp-switch';

                    row.append(left, sw);
                    curRows[cur] = row;
                    rateEls[cur] = rateSpan;
                    listEl.append(row);
                });

                card.append(listEl);

                const btnRow = document.createElement('div');
                btnRow.className = 'sp-btn-row';

                addBtn = document.createElement('button');
                addBtn.type = 'button';
                addBtn.className = 'sp-card-btn';
                addBtn.textContent = 'Добавить валюту';
                addBtn.addEventListener('click', ev => {
                    ev.stopPropagation();
                    setPickerMode(pickerMode === 'store' ? null : 'store');
                });

                uiRefreshBtn = document.createElement('button');
                uiRefreshBtn.type = 'button';
                uiRefreshBtn.className = 'sp-card-btn';
                uiRefreshBtn.textContent = 'Обновить курс';
                uiRefreshBtn.addEventListener('click', () => {
                    if (isFetchingRates) return;
                    setUpdateStatus('Обновление курса...');
                    fetchRates(true, (r, ok) => {
                        if (!ok) {
                            setUpdateStatus('Не удалось загрузить курс');
                            return;
                        }
                        handleFetchedRates(r, true);
                    });
                });

                btnRow.append(addBtn, uiRefreshBtn);
                card.append(btnRow);

                autoRow = document.createElement('div');
                autoRow.className = 'sp-row';
                autoRow.addEventListener('click', () => {
                    updateSettings({ autoUpdateRates: !settings.autoUpdateRates });
                });

                const autoTitle = document.createElement('span');
                autoTitle.className = 'sp-row-name';
                autoTitle.textContent = 'Автообновление курса';

                const autoRight = document.createElement('div');
                autoRight.className = 'sp-auto-right';

                inpBox = document.createElement('span');
                inpBox.className = 'sp-inp-box';
                inpBox.addEventListener('click', ev => ev.stopPropagation());

                rateHoursInp = document.createElement('input');
                rateHoursInp.type = 'number';
                rateHoursInp.min = '1';
                rateHoursInp.max = '720';
                rateHoursInp.step = '1';
                rateHoursInp.className = 'sp-inp-field';
                rateHoursInp.autocomplete = 'off';

                const commitRateHours = () => {
                    const clean = clampHours(rateHoursInp.value, 24);
                    rateHoursInp.value = String(clean);
                    updateSettings({ rateTtlHours: clean });
                };
                rateHoursInp.addEventListener('change', commitRateHours);
                rateHoursInp.addEventListener('blur', commitRateHours);
                rateHoursInp.addEventListener('keydown', ev => {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        rateHoursInp.blur();
                    }
                });

                const unit = document.createElement('span');
                unit.className = 'sp-inp-unit';
                unit.textContent = 'ч.';

                inpBox.append(rateHoursInp, unit);

                const autoSw = document.createElement('div');
                autoSw.className = 'sp-switch';

                autoRight.append(inpBox, autoSw);
                autoRow.append(autoTitle, autoRight);
                card.append(autoRow);

                const statusRow = document.createElement('div');
                statusRow.className = 'sp-status-row';

                uiStatusDot = document.createElement('span');
                uiStatusDot.className = 'sp-status-dot';

                uiStatusText = document.createElement('span');
                uiStatusText.textContent = getDefaultStatusText();

                statusRow.append(uiStatusDot, uiStatusText);
                card.append(statusRow);
            },
            update() {
                syncRowOrderInDom(currencyOrder);
                let visibleCount = 0;
                for (let i = 0; i < ALL_CODES.length; i++) {
                    const cur = ALL_CODES[i];
                    const inList = !!settings.storeCurrencies[cur];
                    if (inList) visibleCount++;
                    if (curRows[cur]) {
                        curRows[cur].classList.toggle('hidden', !inList);
                        curRows[cur].classList.toggle('on', inList && !!show[cur]);
                    }
                    if (rateEls[cur]) {
                        rateEls[cur].textContent = cur === 'RUB'
                            ? '1 рубль'
                            : fmtRate(rates[cur]) + ' ' + CUR_INFO[cur].rateUnit;
                    }
                }
                if (listEl) listEl.classList.toggle('hidden', visibleCount === 0);
                if (addBtn) addBtn.classList.toggle('active', pickerMode === 'store');
                if (autoRow) autoRow.classList.toggle('on', !!settings.autoUpdateRates);
                if (inpBox) inpBox.classList.toggle('disabled', !settings.autoUpdateRates);
                if (rateHoursInp && document.activeElement !== rateHoursInp) {
                    rateHoursInp.value = String(settings.rateTtlHours);
                }
            }
        });
    })();

    // 2. Конвертер валют (в столбик с калькулятором, X,XXX для мелких сумм, перетаскиванием и очисткой)
    (function registerConverterCategory() {
        let listEl = null;
        let addBtn = null;
        let clearBtn = null;
        const rows = {};
        const inputs = {};
        let sourceCur = null;
        let sourceVal = NaN;

        function syncConvOrderInDom(orderArr) {
            syncChildrenOrder(listEl, orderArr, rows);
        }

        function syncConverterVisuals() {
            const hasVal = !!(sourceCur && isFinite(sourceVal));
            let anyVisibleVal = false;
            for (let i = 0; i < ALL_CODES.length; i++) {
                const cur = ALL_CODES[i];
                const row = rows[cur];
                if (!row) continue;
                const val = hasVal ? (cur === sourceCur ? sourceVal : convert(sourceVal, sourceCur, cur)) : NaN;
                row.classList.toggle('has-val', isFinite(val));
                if (settings.converterCurrencies[cur] && inputs[cur] && inputs[cur].value.trim() !== '') {
                    anyVisibleVal = true;
                }
            }
            if (clearBtn) clearBtn.disabled = !anyVisibleVal;
        }

        function applyConvertedValues(cur, clamped) {
            sourceCur = cur;
            sourceVal = clamped;
            for (let i = 0; i < ALL_CODES.length; i++) {
                const c = ALL_CODES[i];
                if (c === cur || !inputs[c]) continue;
                const converted = convert(clamped, cur, c);
                inputs[c].value = isFinite(converted) ? fmtConvOutput(converted) : '';
            }
            syncConverterVisuals();
        }

        clearConverterValues = () => {
            sourceCur = null;
            sourceVal = NaN;
            for (let i = 0; i < ALL_CODES.length; i++) {
                const c = ALL_CODES[i];
                if (inputs[c]) inputs[c].value = '';
            }
            syncConverterVisuals();
        };

        function commitInputExpr(cur, inp) {
            const trimmed = String(inp.value == null ? '' : inp.value).trim();
            if (!trimmed) {
                clearConverterValues();
                return NaN;
            }
            let val = evalCalcExpression(trimmed, false);
            if (!isFinite(val)) val = evalCalcExpression(trimmed, true);

            if (isFinite(val) && val >= 0) {
                const clamped = Math.min(val, MAX_CONV_VAL);
                inp.value = fmtConvSource(clamped);
                applyConvertedValues(cur, clamped);
                return clamped;
            }
            if (sourceCur && isFinite(sourceVal)) {
                if (sourceCur === cur) {
                    inp.value = fmtConvSource(sourceVal);
                } else {
                    const converted = convert(sourceVal, sourceCur, cur);
                    inp.value = isFinite(converted) ? fmtConvOutput(converted) : '';
                }
            } else {
                inp.value = '';
            }
            syncConverterVisuals();
            return NaN;
        }

        function recalcLive(cur, rawValue) {
            const trimmed = String(rawValue == null ? '' : rawValue).trim();
            if (!trimmed) {
                sourceCur = null;
                sourceVal = NaN;
                for (let i = 0; i < ALL_CODES.length; i++) {
                    const c = ALL_CODES[i];
                    if (inputs[c] && c !== cur) inputs[c].value = '';
                }
                syncConverterVisuals();
                return;
            }
            const val = evalCalcExpression(trimmed, true);
            if (!isFinite(val) || val < 0) {
                syncConverterVisuals();
                return;
            }
            applyConvertedValues(cur, Math.min(val, MAX_CONV_VAL));
        }

        registerMenuCategory({
            id: 'converter',
            title: 'Конвертер валют',
            order: 20,
            render(card) {
                listEl = document.createElement('div');
                listEl.className = 'sp-conv-list sp-scroll';

                CURRENCIES_LIST.forEach(item => {
                    const cur = item.code;
                    const row = document.createElement('div');
                    row.className = 'sp-conv-row';

                    const left = document.createElement('div');
                    left.className = 'sp-conv-left';

                    const handle = document.createElement('span');
                    handle.className = 'sp-drag';
                    handle.append(createSvg(ICON_GRIP, '', '7 2 10 20'));
                    bindVerticalDrag(
                        handle, row, cur,
                        () => converterOrder, rows, syncConvOrderInDom,
                        setConverterOrder
                    );

                    const code = document.createElement('span');
                    code.className = 'sp-conv-code';
                    code.textContent = cur;

                    const name = document.createElement('span');
                    name.className = 'sp-conv-name';
                    name.textContent = item.short;

                    left.append(handle, flagSpan(item.flag), code, name);

                    const box = document.createElement('span');
                    box.className = 'sp-conv-box';

                    const inp = document.createElement('input');
                    inp.type = 'text';
                    inp.className = 'sp-conv-inp';
                    inp.placeholder = '0';
                    inp.autocomplete = 'off';
                    inp.spellcheck = false;
                    inp.setAttribute('aria-label', cur);

                    row.addEventListener('click', ev => {
                        if (ev.target !== inp && !handle.contains(ev.target)) inp.focus();
                    });

                    let justFocused = false;
                    let dirty = false;

                    inp.addEventListener('focus', () => {
                        justFocused = true;
                        dirty = false;
                        if (inp.value) inp.select();
                    });
                    inp.addEventListener('mouseup', ev => {
                        if (justFocused) { ev.preventDefault(); justFocused = false; }
                    });
                    inp.addEventListener('input', () => {
                        justFocused = false;
                        dirty = true;
                        recalcLive(cur, inp.value);
                    });
                    inp.addEventListener('keydown', ev => {
                        if (ev.key === 'Enter' && dirty) {
                            ev.preventDefault();
                            dirty = false;
                            if (isFinite(commitInputExpr(cur, inp))) inp.select();
                        }
                    });
                    inp.addEventListener('blur', () => {
                        justFocused = false;
                        if (!dirty) return;
                        dirty = false;
                        commitInputExpr(cur, inp);
                    });

                    box.append(inp);
                    row.append(left, box);
                    listEl.append(row);

                    rows[cur] = row;
                    inputs[cur] = inp;
                });

                const btnRow = document.createElement('div');
                btnRow.className = 'sp-btn-row';

                addBtn = document.createElement('button');
                addBtn.type = 'button';
                addBtn.className = 'sp-card-btn';
                addBtn.textContent = 'Добавить валюту';
                addBtn.addEventListener('click', ev => {
                    ev.stopPropagation();
                    setPickerMode(pickerMode === 'converter' ? null : 'converter');
                });

                clearBtn = document.createElement('button');
                clearBtn.type = 'button';
                clearBtn.className = 'sp-card-btn';
                clearBtn.textContent = 'Очистить';
                clearBtn.disabled = true;
                clearBtn.addEventListener('click', ev => {
                    ev.stopPropagation();
                    if (clearBtn.disabled) return;
                    clearConverterValues();
                });

                btnRow.append(addBtn, clearBtn);
                card.append(listEl, btnRow);
            },
            update() {
                if (categoryEls.converter) {
                    categoryEls.converter.classList.toggle('hidden', !settings.converterSection);
                }

                syncConvOrderInDom(converterOrder);

                let activeCount = 0;
                for (let i = 0; i < ALL_CODES.length; i++) {
                    const cur = ALL_CODES[i];
                    const on = !!settings.converterCurrencies[cur];
                    if (on) activeCount++;
                    if (rows[cur]) rows[cur].classList.toggle('hidden', !on);
                }

                if (listEl) listEl.classList.toggle('hidden', activeCount === 0);
                if (addBtn) addBtn.classList.toggle('active', pickerMode === 'converter');

                if (sourceCur && isFinite(sourceVal)) {
                    for (let i = 0; i < ALL_CODES.length; i++) {
                        const cur = ALL_CODES[i];
                        if (!inputs[cur] || document.activeElement === inputs[cur]) continue;
                        const val = cur === sourceCur ? sourceVal : convert(sourceVal, sourceCur, cur);
                        inputs[cur].value = isFinite(val)
                            ? (cur === sourceCur ? fmtConvSource(val) : fmtConvOutput(val))
                            : '';
                    }
                }
                syncConverterVisuals();
            }
        });
    })();

    // 3. Интерфейс
    (function registerInterfaceCategory() {
        const toggles = {};
        const origButtons = {};
        const roundButtons = {};
        let chkGrid = null;
        const chkItems = {};
        let opacitySlider = null;
        let opacityValLbl = null;

        const items = [
            { key: 'walletHeader',       title: 'Валютный баланс' },
            { key: 'cartSavings',        title: 'Показ экономии в корзине' },
            { key: 'cartHelper',         title: 'Показ нехватки баланса в корзине' },
            { key: 'converterSection',   title: 'Конвертер валют' },
            { key: 'autoClearConverter', title: 'Автоочистка конвертера' }
        ];

        function toggleDiscountCurrency(cur) {
            if (settings.originalMode === 'all') {
                const nextMap = Object.assign({}, settings.alwaysCurrencies);
                nextMap[cur] = !nextMap[cur];
                updateSettings({ alwaysCurrencies: nextMap });
            } else if (settings.originalMode === 'tooltip') {
                const nextMap = Object.assign({}, settings.bannerCurrencies);
                nextMap[cur] = !nextMap[cur];
                updateSettings({ bannerCurrencies: nextMap });
            }
        }

        registerMenuCategory({
            id: 'interface',
            title: 'Интерфейс',
            order: 30,
            render(card) {
                const origBlock = document.createElement('div');
                origBlock.className = 'sp-block';

                const origTitle = document.createElement('span');
                origTitle.className = 'sp-block-title';
                origTitle.textContent = 'Отображение скидок';

                const seg = document.createElement('div');
                seg.className = 'sp-seg';

                [
                    { id: 'all',     label: 'Всегда' },
                    { id: 'tooltip', label: 'Баннер' },
                    { id: 'off',     label: 'Скрыть' }
                ].forEach(m => {
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.textContent = m.label;
                    b.addEventListener('click', () => updateSettings({ originalMode: m.id }));
                    seg.append(b);
                    origButtons[m.id] = b;
                });

                chkGrid = document.createElement('div');
                chkGrid.className = 'sp-chk-grid';

                CURRENCIES_LIST.forEach(curObj => {
                    const cur = curObj.code;
                    const item = document.createElement('div');
                    item.className = 'sp-chk-item';
                    item.setAttribute('role', 'switch');
                    item.tabIndex = 0;

                    const code = document.createElement('span');
                    code.textContent = cur;

                    item.append(flagSpan(curObj.flag), code);
                    item.addEventListener('click', ev => {
                        ev.stopPropagation();
                        toggleDiscountCurrency(cur);
                    });
                    item.addEventListener('keydown', ev => {
                        if (ev.key === 'Enter' || ev.key === ' ') {
                            ev.preventDefault();
                            toggleDiscountCurrency(cur);
                        }
                    });

                    chkItems[cur] = item;
                    chkGrid.append(item);
                });

                origBlock.append(origTitle, seg, chkGrid);
                card.append(origBlock);

                const roundBlock = document.createElement('div');
                roundBlock.className = 'sp-block';

                const roundTitle = document.createElement('span');
                roundTitle.className = 'sp-block-title';
                roundTitle.textContent = 'Округление цен';

                const roundSeg = document.createElement('div');
                roundSeg.className = 'sp-seg sp-seg-2';

                [
                    { id: 'int', label: 'Целые' },
                    { id: 'dec', label: 'Точные' }
                ].forEach(m => {
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.textContent = m.label;
                    b.addEventListener('click', () => updateSettings({ priceRounding: m.id }));
                    roundSeg.append(b);
                    roundButtons[m.id] = b;
                });

                roundBlock.append(roundTitle, roundSeg);
                card.append(roundBlock);

                items.forEach(item => {
                    const row = createToggleRow(item.title, () => {
                        updateSettings({ [item.key]: !settings[item.key] });
                    });
                    card.append(row);
                    toggles[item.key] = row;
                });

                const opBlock = document.createElement('div');
                opBlock.className = 'sp-block';

                const opTop = document.createElement('div');
                opTop.className = 'sp-block-top';

                const opTitle = document.createElement('span');
                opTitle.className = 'sp-block-title';
                opTitle.textContent = 'Непрозрачность кнопки';

                opacityValLbl = document.createElement('span');
                opacityValLbl.className = 'sp-val-badge';

                opTop.append(opTitle, opacityValLbl);

                opacitySlider = document.createElement('input');
                opacitySlider.type = 'range';
                opacitySlider.min = '0';
                opacitySlider.max = '100';
                opacitySlider.step = '5';
                opacitySlider.className = 'sp-range';

                const endPreview = () => {
                    if (uiRoot) uiRoot.classList.remove('sp-preview-op');
                };

                opacitySlider.addEventListener('pointerdown', () => {
                    if (uiRoot) uiRoot.classList.add('sp-preview-op');
                });
                opacitySlider.addEventListener('input', () => {
                    const v = clampOpacity(opacitySlider.value);
                    if (opacityValLbl) opacityValLbl.textContent = v + '%';
                    opacitySlider.style.setProperty('--sp-pct', v + '%');
                    applyButtonOpacity(v);
                });
                opacitySlider.addEventListener('change', () => {
                    endPreview();
                    updateSettings({ btnOpacity: clampOpacity(opacitySlider.value) });
                });
                opacitySlider.addEventListener('pointerup', endPreview);
                opacitySlider.addEventListener('pointercancel', endPreview);
                opacitySlider.addEventListener('blur', endPreview);

                opBlock.append(opTop, opacitySlider);
                card.append(opBlock);
            },
            update() {
                items.forEach(item => {
                    if (toggles[item.key]) toggles[item.key].classList.toggle('on', !!settings[item.key]);
                });

                if (toggles.autoClearConverter) {
                    toggles.autoClearConverter.classList.toggle('hidden', !settings.converterSection);
                }

                Object.keys(origButtons).forEach(k => {
                    origButtons[k].classList.toggle('active', settings.originalMode === k);
                });

                Object.keys(roundButtons).forEach(k => {
                    roundButtons[k].classList.toggle('active', settings.priceRounding === k);
                });

                if (chkGrid) {
                    const isAlways = settings.originalMode === 'all';
                    const isBanner = settings.originalMode === 'tooltip';
                    let visibleCount = 0;

                    if (isAlways || isBanner) {
                        syncChildrenOrder(chkGrid, currencyOrder, chkItems);
                        const map = isAlways ? settings.alwaysCurrencies : settings.bannerCurrencies;
                        for (let i = 0; i < currencyOrder.length; i++) {
                            const cur = currencyOrder[i];
                            const item = chkItems[cur];
                            if (!item) continue;
                            const inStore = !!settings.storeCurrencies[cur];
                            const canShow = inStore && (!isAlways || !!show[cur]);
                            if (canShow) visibleCount++;
                            item.classList.toggle('hidden', !canShow);
                            const on = canShow && !!map[cur];
                            item.classList.toggle('checked', on);
                            item.setAttribute('aria-checked', on ? 'true' : 'false');
                        }
                    }

                    chkGrid.classList.toggle('hidden', (!isAlways && !isBanner) || visibleCount === 0);
                }

                if (opacitySlider && document.activeElement !== opacitySlider) {
                    opacitySlider.value = String(settings.btnOpacity);
                    opacitySlider.style.setProperty('--sp-pct', settings.btnOpacity + '%');
                }
                if (opacityValLbl) opacityValLbl.textContent = settings.btnOpacity + '%';
            }
        });
    })();

    /* ================= СИНХРОНИЗАЦИЯ МЕЖДУ ВКЛАДКАМИ ================= */
    function triggerSyncUpdate(needsScan, updateTamperMenu) {
        if (document.hidden) {
            pendingSync = true;
            if (needsScan) pendingSyncNeedsScan = true;
            return;
        }
        pendingSync = false;
        pendingSyncNeedsScan = false;
        pendingUiSync = false;
        pendingCartSync = false;
        applyDOMUpdate(needsScan, updateTamperMenu);
    }

    function setupTabSync() {
        if (typeof GM_addValueChangeListener !== 'function') return;

        GM_addValueChangeListener(SHOW_KEY, (_name, _oldVal, _newVal, remote) => {
            if (!remote) return;
            const nextShow = loadShow();
            if (sameAllMap(show, nextShow)) return;
            const wasAny = anyShow();
            show = nextShow;
            syncActiveCurrencyLists();
            triggerSyncUpdate(!wasAny && anyShow(), true);
        });

        GM_addValueChangeListener(ORDER_KEY, (_name, _oldVal, _newVal, remote) => {
            if (!remote) return;
            const nextOrder = loadOrder(ORDER_KEY);
            if (sameOrder(currencyOrder, nextOrder)) return;
            currencyOrder = nextOrder;
            syncActiveCurrencyLists();
            triggerSyncUpdate(false, true);
        });

        GM_addValueChangeListener(CONV_ORDER_KEY, (_name, _oldVal, _newVal, remote) => {
            if (!remote) return;
            const nextOrder = loadOrder(CONV_ORDER_KEY);
            if (sameOrder(converterOrder, nextOrder)) return;
            converterOrder = nextOrder;
            if (document.hidden) pendingUiSync = true;
            else updateMenuUI();
        });

        GM_addValueChangeListener(WALLET_CACHE_KEY, (_name, _oldVal, _newVal, remote) => {
            if (!remote) return;
            const nextBal = loadCachedWallet();
            if (!nextBal) return;
            fetchedWallet = nextBal;
            if (isCartPage() && settings.cartHelper) {
                if (document.hidden) pendingCartSync = true;
                else updateCartHelper(true);
            }
        });

        GM_addValueChangeListener(SETTINGS_KEY, (_name, _oldVal, _newVal, remote) => {
            if (!remote) return;
            const prev = settings;
            const nextSettings = loadSettings();
            if (sameSettings(prev, nextSettings)) return;
            const wasAny = anyShow();
            const storeChanged = !sameAllMap(prev.storeCurrencies, nextSettings.storeCurrencies);
            settings = nextSettings;
            syncActiveCurrencyLists();

            if (isOnlyUiSettingChange(prev, nextSettings)) {
                if (!sameAllMap(prev.bannerCurrencies, nextSettings.bannerCurrencies)) hideOriginalTooltip();
                if (document.hidden) pendingUiSync = true;
                else updateMenuUI();
                return;
            }
            triggerSyncUpdate(!wasAny && anyShow(), storeChanged);
        });

        GM_addValueChangeListener(CACHE_KEY, (_name, _oldVal, _newVal, remote) => {
            if (!remote) return;
            const nextRates = computeEffectiveRates();
            if (sameRates(rates, nextRates)) {
                if (document.hidden) pendingUiSync = true;
                else updateMenuUI();
                return;
            }
            rates = nextRates;
            triggerSyncUpdate(false, false);
        });

        document.addEventListener('visibilitychange', () => {
            if (document.hidden) return;
            if (pendingSync) {
                const needsScan = pendingSyncNeedsScan;
                pendingSync = false;
                pendingSyncNeedsScan = false;
                pendingUiSync = false;
                pendingCartSync = false;
                applyDOMUpdate(needsScan, true);
            } else {
                if (pendingUiSync) {
                    pendingUiSync = false;
                    updateMenuUI();
                }
                if (pendingCartSync) {
                    pendingCartSync = false;
                    if (isCartPage() && settings.cartHelper) updateCartHelper(true);
                }
            }

            if (settings.autoUpdateRates && !isCoreRatesComplete(cachedRates(false))) {
                fetchRates(false, handleFetchedRates);
            }
        });
    }

    /* ================= МЕНЮ TAMPERMONKEY / SCRIPTCAT ================= */
    function registerMenuCommands() {
        if (typeof GM_registerMenuCommand !== 'function') return;

        if (typeof GM_unregisterMenuCommand === 'function') {
            menuIds.forEach(id => {
                try { GM_unregisterMenuCommand(id); } catch (e) {}
            });
        }
        menuIds = [];

        menuIds.push(GM_registerMenuCommand('⚙️ Открыть / скрыть панель ' + APP_NAME, () => {
            setMenuOpen(!isMenuOpen);
        }));

        currencyOrder.forEach(cur => {
            if (!settings.storeCurrencies[cur]) return;
            menuIds.push(GM_registerMenuCommand(
                (show[cur] ? '✅ ' : '❌ ') + cur + ' (' + CUR_INFO[cur].short + ')',
                () => toggleCurrency(cur)
            ));
        });

        menuIds.push(GM_registerMenuCommand('🔄 Обновить курс', () => {
            fetchRates(true, handleFetchedRates);
        }));
    }

    /* ================= СТАРТ ================= */
    rates = computeEffectiveRates();
    syncActiveCurrencyLists();

    buildSteamMenu();
    setupOriginalTooltip();
    setupSpaNavigation();
    registerMenuCommands();
    setupTabSync();

    window.addEventListener('resize', scheduleResizeAlign, { passive: true });
    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
            alignOriginalPriceColumns(true);
            syncKeepHeights();
        }).catch(() => {});
    }

    scan(document.body);

    if (document.readyState !== 'complete') {
        window.addEventListener('load', () => {
            if (!document.body) return;
            scan(document.body, false);
            recheckDiscountStrikes(true);
            syncTooltipHosts();
            alignOriginalPriceColumns(true);
            syncKeepHeights();
            if (isAddFundsPage()) cleanupAddFundsCustomRows();
            if (isCartPage()) updateCartHelper(false);
        }, { once: true });
    }

    if (isCartPage()) {
        if (settings.cartHelper) readWalletBalance();
        setTimeout(() => updateCartHelper(false), 700);
        setTimeout(() => updateCartHelper(false), 1800);
    }

    isObserving = true;
    observer.observe(document.body, OBSERVER_OPTS);

    fetchRates(false, handleFetchedRates);
})();
