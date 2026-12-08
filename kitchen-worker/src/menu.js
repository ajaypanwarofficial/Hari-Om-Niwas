// Hari Om Niwas kitchen menu: the one list the orders system trusts for names and prices.
// Keep in step with MENU in docs/stay/index.html (Phase 2 makes the guest page read it from here).
// [English name as the guest page sends it, price, Hindi name for the kitchen screen, hours of notice]
export const SECTIONS = [
  ['Chai & coffee', [
    ['Chai', 50, 'चाय'],
    ['Kangra tea (Green)', 50, 'कांगड़ा चाय (ग्रीन)'],
    ['Kangra tea (Black)', 50, 'कांगड़ा चाय (ब्लैक)'],
    ['Instant coffee, black', 35, 'काली कॉफ़ी (इंस्टेंट)'],
    ['Instant coffee, milk', 50, 'दूध वाली कॉफ़ी (इंस्टेंट)'],
    ['AeroPress coffee', 180, 'एयरोप्रेस कॉफ़ी'],
    ['French Press coffee', 180, 'फ्रेंच प्रेस कॉफ़ी'],
  ]],
  ['Nashta', [
    ['Parantha (Aloo)', 120, 'आलू परांठा'],
    ['Parantha (Pyaaz)', 120, 'प्याज़ परांठा'],
    ['Parantha (Mix)', 120, 'मिक्स परांठा'],
    ['Poha', 100, 'पोहा'],
    ['Upma', 120, 'उपमा'],
    ['Besan Chilla', 130, 'बेसन चीला'],
    ['Butter toast', 60, 'बटर टोस्ट (2)'],
    ['Plain toast', 50, 'सादा टोस्ट (2)'],
  ]],
  ['Jeeman', [
    ['Ghar ki Thali', 300, 'घर की थाली', 1],
    ['Jodhpur Thali', 550, 'जोधपुरी थाली', 2],
    ['Dal Baati Churma', 400, 'दाल बाटी चूरमा', 1],
    ['Dal Dhokli', 300, 'दाल ढोकली', 1],
  ]],
  ['Small things', [
    ['Dal Khichdi', 220, 'दाल खिचड़ी'],
    ['Masala Khichiya', 80, 'मसाला खीचिया'],
    ['Masala Papad', 80, 'मसाला पापड़'],
    ['Dal Chawal', 220, 'दाल चावल'],
    ['Mix Veg Pakoda', 180, 'मिक्स वेज पकोड़ा'],
  ]],
  ['Water', [
    ['Mineral water', 20, 'पानी की बोतल'],
  ]],
];

export const MENU = Object.create(null);
for (const [section, items] of SECTIONS) {
  for (const [name, price, hi, notice] of items) MENU[name] = { name, price, hi, notice: notice || 0, section };
}
