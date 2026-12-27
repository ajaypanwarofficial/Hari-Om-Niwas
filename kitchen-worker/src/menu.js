// Hari Om Niwas kitchen menu: the one list the orders system trusts for names, with each dish's starting price.
// A price changed in the family app is kept in D1 (kv row 'prices') and wins over the one here.
// MENU in docs/stay/index.html is only the guest page's fallback when it can't reach us: keep the dish names in step.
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

// What we serve with each dish, for the kitchen app's menu tab: [simple English, simple Hindi].
// Plain facts only, so Mom knows what goes on the plate. Keep the contents in step with the guest menu
// (MENU in docs/stay/index.html): if the guest menu promises it, it's listed here. Dishes whose name says it all have no line.
const PARANTHA = ['1 piece, with dahi and achaar.', '1 परांठा, साथ में दही और अचार।'];
const ROASTED = ['Roasted, topped with onion, tomato and lime.', 'सिका हुआ, ऊपर प्याज़, टमाटर और नींबू।'];
export const DETAILS = {
  'Chai': ['Adrak and a little masala. Sugar on the side.', 'अदरक और थोड़ा मसाला। चीनी अलग से।'],
  'Kangra tea (Green)': ['No milk.', 'बिना दूध।'],
  'Kangra tea (Black)': ['No milk.', 'बिना दूध।'],
  'AeroPress coffee': ['Freshly ground beans.', 'ताज़ी पिसी कॉफ़ी।'],
  'French Press coffee': ['Freshly ground beans.', 'ताज़ी पिसी कॉफ़ी।'],
  'Parantha (Aloo)': PARANTHA,
  'Parantha (Pyaaz)': PARANTHA,
  'Parantha (Mix)': PARANTHA,
  'Poha': ['Peanuts and curry leaves. Lime on the side.', 'मूंगफली और करी पत्ता। नींबू अलग से।'],
  'Besan Chilla': ['With green chutney.', 'हरी चटनी के साथ।'],
  'Butter toast': ['2 slices, whole wheat bread, butter.', '2 स्लाइस, आटे की ब्रेड, मक्खन लगाकर।'],
  'Plain toast': ['2 slices, whole wheat bread.', '2 स्लाइस, आटे की ब्रेड।'],
  'Ghar ki Thali': ['Sabji of the day, mixed dal, rice, 4 roti, salad, achaar, papad.', 'आज की सब्ज़ी, मिक्स दाल, चावल, 4 रोटी, सलाद, अचार, पापड़।'],
  'Jodhpur Thali': ['Sabjis of the day (gatta, rabodi), Jodhpuri khichdi or rice, dal or kadhi, roti, papad or khichiya, boondi raita, achaar, ghee-gur churma.', 'आज की सब्ज़ियाँ (गट्टा, राबोड़ी), जोधपुरी खिचड़ी या चावल, दाल या कढ़ी, रोटी, पापड़ या खीचिया, बूंदी रायता, अचार, घी-गुड़ चूरमा।'],
  'Dal Baati Churma': ['Dal, baati and churma, as much as they want.', 'दाल, बाटी और चूरमा, जितना वे चाहें।'],
  'Dal Dhokli': ['Wheat dhokli cooked in dal.', 'आटे की ढोकली, दाल में पकी हुई।'],
  'Dal Khichdi': ['Rice, dal, ghee. With dahi and achaar.', 'चावल, दाल, घी। साथ में दही और अचार।'],
  'Masala Khichiya': ROASTED,
  'Masala Papad': ROASTED,
  'Mineral water': ['1 sealed bottle.', '1 सील बंद बोतल।'],
};

export const MENU = Object.create(null);
for (const [section, items] of SECTIONS) {
  for (const [name, price, hi, notice] of items) MENU[name] = { name, price, hi, notice: notice || 0, section };
}
