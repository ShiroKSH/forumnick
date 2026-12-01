import { compareOffer, DAY } from '../../entities/price/history.mjs';

const money = new Intl.NumberFormat('ru-RU');
const shortMoney = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 });
const displayDate = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', dateStyle: 'medium' });
const labels = { sell: 'Продажа', buy: 'Скупка' };
const freshness = { fresh: 'Свежие данные', old: 'Данные старше недели', stale: 'Данные старше месяца' };

function node(tag, value, className) {
  const element = document.createElement(tag);
  element.textContent = value;
  if (className) element.className = className;
  return element;
}

async function api(path, query, options) {
  const url = new URL('/api/' + path, location.origin);
  if (query) url.search = new URLSearchParams(query);
  const response = await fetch(url, options);
  const data = await response.json();
  if (response.ok) return data;
  const reset = data.resetsAt ? ' Сброс ' + new Date(data.resetsAt * 1000).toLocaleString('ru-RU') + '.' : '';
  throw new Error((data.error ?? 'Не удалось получить ответ') + reset);
}

function showQuote(element, side, quote) {
  element.replaceChildren(node('h3', labels[side]));
  if (!quote) {
    element.append(node('p', 'Записей нет', 'muted small'));
    return;
  }
  element.append(
    node('p', money.format(quote.price), 'quote-price'),
    node('p', displayDate.format(Date.parse(quote.date)) + ' / ' + freshness[quote.freshness], 'small ' + quote.freshness),
    node('p', `Медиана ${money.format(quote.median)} / дней с данными ${quote.days}`, 'muted small'),
  );
}

function drawChart(canvas, report) {
  const bounds = canvas.getBoundingClientRect();
  const width = Math.floor(bounds.width);
  const height = Math.floor(bounds.height);
  if (!width || !height || !report) return '';
  const ratio = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  const points = [report.sell?.chart ?? [], report.buy?.chart ?? []];
  const all = points.flat();
  if (!all.length) return 'Нет данных для графика.';
  const first = Math.min(...all.map(point => Date.parse(point.date)));
  const last = Math.max(...all.map(point => Date.parse(point.date)));
  const low = Math.min(...all.map(point => point.price));
  const high = Math.max(...all.map(point => point.price));
  const min = low * .9;
  const max = high * 1.06;
  const left = width >= 600 ? 80 : 62;
  const right = width - 10;
  const y = price => height - 14 - (price - min) / (max - min) * (height - 28);
  const x = date => first === last ? (left + right) / 2 : left + (Date.parse(date) - first) / (last - first) * (right - left);
  ctx.font = '12px system-ui';
  ctx.fillStyle = '#adb7ae';
  ctx.strokeStyle = '#3a443c';
  for (let step = 0; step <= 4; step += 1) {
    const price = min + (max - min) * step / 4;
    const line = y(price);
    ctx.beginPath();
    ctx.moveTo(left, line);
    ctx.lineTo(right, line);
    ctx.stroke();
    ctx.fillText(shortMoney.format(price), 0, line + 4, left - 6);
  }
  const style = getComputedStyle(canvas);
  points.forEach((series, index) => {
    ctx.strokeStyle = ctx.fillStyle = style.getPropertyValue(index === 0 ? '--sell' : '--buy').trim();
    ctx.lineWidth = 2;
    ctx.beginPath();
    series.forEach((point, position) => {
      if (!position || Date.parse(point.date) - Date.parse(series[position - 1].date) > 14 * DAY) {
        ctx.moveTo(x(point.date), y(point.price));
      } else {
        ctx.lineTo(x(point.date), y(point.price));
      }
    });
    ctx.stroke();
    for (const point of series) {
      ctx.beginPath();
      ctx.arc(x(point.date), y(point.price), 2.8, 0, 2 * Math.PI);
      ctx.fill();
    }
  });
  return displayDate.formatRange(first, last);
}

export async function mountMarket() {
  const get = id => document.getElementById(id);
  const server = get('server');
  const search = get('search');
  const items = get('items');
  const matches = get('matches');
  const status = get('market-status');
  const reportElement = get('report');
  const side = get('side');
  const offer = get('offer');
  const ask = get('ask');
  const answer = get('answer');
  const canvas = get('chart');
  let report;
  let selected = '';
  let itemRequest = 0;
  let reportRequest = 0;
  let timer;
  let asking = false;

  function offerPrice() {
    const value = offer.value.replace(/\s/g, '');
    if (!value) return null;
    const price = Number(value);
    return /^\d+$/.test(value) && Number.isSafeInteger(price) && price > 0 ? price : NaN;
  }

  function renderComparison() {
    const price = offerPrice();
    const quote = report?.[side.value];
    const delta = compareOffer(quote, price);
    let message = 'Укажите цену, чтобы сравнить её с медианой.';
    if (Number.isNaN(price)) message = 'Введите целую положительную цену.';
    else if (!quote) message = 'По этой стороне рынка нет записей.';
    else if (quote.freshness !== 'fresh' || quote.days < 3) message = 'Для сравнения нужно минимум 3 дня наблюдений и запись за последние 7 дней.';
    else if (delta !== null) {
      message = delta === 0 ? 'Цена близка к медиане.' : `Цена на ${money.format(Math.abs(delta))}% ${delta > 0 ? 'выше' : 'ниже'} медианы.`;
    }
    get('comparison').textContent = message;
    ask.disabled = asking || Number.isNaN(price);
  }

  function renderChart() {
    const range = drawChart(canvas, report);
    get('chart-range').textContent = range;
    canvas.setAttribute('aria-label', range ? 'Дневные значения продажи и скупки. ' + range : 'История цен');
  }

  function resetReport() {
    report = undefined;
    reportElement.hidden = true;
    get('advice-controls').disabled = true;
    status.hidden = false;
    answer.textContent = '';
  }

  async function selectItem(name) {
    selected = name;
    for (const button of items.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.textContent === name));
    }
    const request = ++reportRequest;
    resetReport();
    offer.value = '';
    status.textContent = 'Загружаем историю…';
    try {
      const history = await api('history', { server: server.value, name });
      if (request !== reportRequest) return;
      if (!history.buy && !history.sell) {
        status.textContent = 'По этому предмету нет записей с ценами.';
        return;
      }
      report = history;
      get('selected-server').textContent = server.selectedOptions[0].textContent;
      get('item-name').textContent = name;
      for (const type of ['sell', 'buy']) showQuote(get(type + '-quote'), type, history[type]);
      side.value = history.sell ? 'sell' : 'buy';
      const source = get('source');
      source.replaceChildren(document.createTextNode('История ArzMarket / '));
      for (const type of ['sell', 'buy']) {
        if (type === 'buy') source.append(' / ');
        const dataset = history.sources[type];
        const link = node('a', labels[type] + (dataset.origin === 'bundled' ? ' (копия в форке)' : ''));
        link.href = dataset.origin === 'bundled'
          ? `https://github.com/ShiroKSH/forumnick/blob/main/avg_price/info_users_${type}_${history.server}.json`
          : dataset.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        source.append(link);
      }
      status.hidden = true;
      reportElement.hidden = false;
      get('advice-controls').disabled = false;
      renderComparison();
      renderChart();
    } catch (error) {
      if (request === reportRequest) status.textContent = error.message;
    }
  }

  function searchItems() {
    clearTimeout(timer);
    const request = ++itemRequest;
    items.replaceChildren();
    matches.textContent = 'Ищем предметы…';
    timer = setTimeout(async () => {
      try {
        const result = await api('items', { server: server.value, q: search.value });
        if (request !== itemRequest) return;
        items.replaceChildren(...result.items.map(name => {
          const entry = node('li', '');
          const button = node('button', name);
          button.type = 'button';
          button.setAttribute('aria-pressed', String(selected === name));
          button.addEventListener('click', () => selectItem(name));
          entry.append(button);
          return entry;
        }));
        matches.textContent = result.total > result.items.length
          ? `Первые ${result.items.length} из ${money.format(result.total)}. Уточните поиск.`
          : result.total ? `Найдено ${result.total}` : 'Предметы не найдены.';
      } catch (error) {
        if (request === itemRequest) matches.textContent = error.message;
      }
    }, 140);
  }

  server.addEventListener('change', () => {
    selected = '';
    reportRequest += 1;
    items.replaceChildren();
    resetReport();
    status.textContent = 'Выберите предмет в списке.';
    searchItems();
  });
  search.addEventListener('input', searchItems);
  for (const control of [side, offer]) control.addEventListener('input', () => {
    answer.textContent = '';
    renderComparison();
  });
  ask.addEventListener('click', async () => {
    const price = offerPrice();
    if (!report || asking || Number.isNaN(price)) return;
    const currentReport = report;
    const currentSide = side.value;
    asking = true;
    renderComparison();
    answer.textContent = 'Проверяем лимит подписки и готовим ответ…';
    const show = message => {
      if (report === currentReport && side.value === currentSide && price === offerPrice()) answer.textContent = message;
    };
    try {
      const result = await api('advice', null, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ server: report.server, name: report.name, side: currentSide, offer: price }),
      });
      show(result.advice);
    } catch (error) {
      show(error.message);
    } finally {
      asking = false;
      renderComparison();
    }
  });
  new ResizeObserver(renderChart).observe(canvas);

  try {
    const servers = await api('servers');
    server.replaceChildren(...servers.map(value => {
      const option = node('option', value === 'vc' ? 'Vice City' : value.replace(/(^|-)([a-z])/g, (_, gap, letter) => (gap ? ' ' : '') + letter.toUpperCase()));
      option.value = value;
      return option;
    }));
    if (servers.includes('phoenix')) server.value = 'phoenix';
    server.disabled = search.disabled = false;
    searchItems();
  } catch (error) {
    matches.textContent = error.message;
  }
}
