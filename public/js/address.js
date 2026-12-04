// The optional address: country, then only that country's counties, then only that county's towns. Everything else is typed.
// The lists are static files, loaded only for the country that was chosen.
import { h, field } from './lib.js';

let countryList = null;
const places = new Map();
const countries = async () => (countryList ||= await (await fetch('/data/geo/countries.json')).json());
const placesOf = async (iso) => {
  if (!places.has(iso)) places.set(iso, await (await fetch(`/data/geo/${encodeURIComponent(iso)}.json`)).json());
  return places.get(iso);
};

// The saved values as one line with no labels, for example "Nairobi, Kawangware, Mayers, B3 next to a petrol station".
export const addressLine = (a = {}) => [a.county, a.town, a.street, a.house, a.country && a.country !== 'Kenya' ? a.country : ''].filter(Boolean).join(', ');
export const countryCode = async (name) => (await countries()).find(([, n]) => n === name)?.[0] || '';

const NOT_LISTED = 'My place is not listed';
export function addressFields(a = {}, { required = false } = {}) {
  const [cl, country] = field('Country', 'country', { tag: 'select' });
  const [kl, county] = field('County, province or state', 'county', { tag: 'select' });
  const [tl, town] = field('Town or area', 'town', { tag: 'select' });
  const [nl, other] = field('Type your town or area', 'townOther', { maxlength: '80' });
  const [sl, street] = field('Street', 'street', { maxlength: '120', value: a.street || '', autocomplete: 'address-line1' });
  const [hl, house] = field('House or house number, and a short description', 'house', { maxlength: '160', value: a.house || '', placeholder: 'For example: B3, next to a petrol station' });
  const fill = (select, list, empty) => select.replaceChildren(h('option', { value: '' }, empty), ...list.map((x) => h('option', { value: x }, x)));
  let data = {};
  let typing = false;
  const show = () => {
    const counties = Object.keys(data).length > 0;
    const towns = county.options.length > 0 && (data[county.value] || []).length > 0;
    kl.hidden = county.hidden = !country.value || !counties;
    tl.hidden = town.hidden = !(county.value && towns);
    typing = Boolean(country.value) && (!counties || Boolean(county.value) && (!towns || town.value === NOT_LISTED));
    nl.hidden = other.hidden = !typing;
    country.required = required;
    county.required = required && !county.hidden; // a hidden box that is "required" would stop the form from sending
  };
  function setCounty(keepTown) {
    const list = data[county.value] || [];
    fill(town, list.length ? [...list, NOT_LISTED] : [], 'Choose a town');
    other.value = '';
    if (keepTown) { if (list.includes(keepTown)) town.value = keepTown; else { other.value = keepTown; if (list.length) town.value = NOT_LISTED; } }
    show();
  }
  async function setCountry(keepCounty, keepTown) {
    const iso = country.value ? await countryCode(country.value) : '';
    data = iso ? await placesOf(iso).catch(() => ({})) : {};
    fill(county, Object.keys(data), 'Choose a county');
    if (keepCounty && data[keepCounty]) county.value = keepCounty;
    setCounty(keepTown);
  }
  country.onchange = () => setCountry('', '');
  county.onchange = () => setCounty('');
  town.onchange = show;
  fill(country, [], required ? 'Choose a country' : 'Choose a country (optional)');
  fill(county, [], 'Choose a county');
  fill(town, [], 'Choose a town');
  show();
  countries().then(async (list) => {
    fill(country, list.map(([, n]) => n), required ? 'Choose a country' : 'Choose a country (optional)');
    country.value = a.country || '';
    await setCountry(a.county || '', a.town || '');
  }).catch(() => {});
  const el = h('div', { class: 'address' }, cl, country, kl, county, tl, town, nl, other, sl, street, hl, house);
  const get = () => ({ country: country.value, county: county.value, town: typing ? other.value.trim() : town.value, street: street.value.trim(), house: house.value.trim() });
  return { el, get, selects: [country, county] };
}
