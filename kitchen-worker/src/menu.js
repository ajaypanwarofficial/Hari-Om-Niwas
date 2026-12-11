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

// What's in each dish, for the kitchen app's menu tab: [guest menu text, word for word, as in docs/stay/index.html; Hindi for Mom].
// Keep the English in step with the guest menu.
const PARANTHA = ['Per piece, with dahi and ghar ka achaar.', 'एक पीस, साथ में दही और घर का अचार।'];
const KANGRA = ['Leaf from the old gardens of Himachal. No milk needed.', 'हिमाचल के पुराने बागानों की पत्ती। दूध नहीं डालना।'];
const TOAST = 'दो स्लाइस, सिर्फ़ आटे (होल व्हीट) की ब्रेड।';
const KHICHIYA = ['Roasted, with onion, tomato and a squeeze of lime.', 'सिका हुआ, ऊपर प्याज़, टमाटर और नींबू।'];
export const DETAILS = {
  'Chai': ['Adrak, a little masala, boiled the proper way. Sugar on the side.', 'अदरक, थोड़ा मसाला, अच्छे से उबली हुई। चीनी अलग से।'],
  'Kangra tea (Green)': KANGRA,
  'Kangra tea (Black)': KANGRA,
  'Instant coffee, black': ['No judgement. Sometimes coffee is just coffee.', 'बिना दूध की इंस्टेंट कॉफ़ी।'],
  'Instant coffee, milk': ['No judgement. Sometimes coffee is just coffee.', 'दूध वाली इंस्टेंट कॉफ़ी।'],
  'AeroPress coffee': ['Freshly ground Indian beans. Clean and quick.', 'ताज़ी पिसी भारतीय कॉफ़ी बीन्स, एयरोप्रेस में।'],
  'French Press coffee': ['Freshly ground Indian beans. Full and round.', 'ताज़ी पिसी भारतीय कॉफ़ी बीन्स, फ्रेंच प्रेस में।'],
  'Parantha (Aloo)': PARANTHA,
  'Parantha (Pyaaz)': PARANTHA,
  'Parantha (Mix)': PARANTHA,
  'Poha': ['Flattened rice, peanuts, curry leaves, lime on the side.', 'पोहा, मूंगफली, करी पत्ता। नींबू साथ में अलग से।'],
  'Upma': ['Soft, savoury, and better than its reputation.', 'नरम, नमकीन उपमा।'],
  'Besan Chilla': ['Gram-flour pancakes with green chutney.', 'बेसन के चीले, हरी चटनी के साथ।'],
  'Butter toast': ['Two slices, whole wheat bread only.', TOAST + ' मक्खन लगाकर।'],
  'Plain toast': ['Two slices, whole wheat bread only.', TOAST],
  'Ghar ki Thali': ['Sabji of the day, mixed dal, chawal, 4 roti, salad, achaar and papad.', 'आज की सब्ज़ी, मिक्स दाल, चावल, 4 रोटी, सलाद, अचार और पापड़।'],
  'Jodhpur Thali': ['Sabjis of the day (gatta, rabodi, what the market gave us), Jodhpuri khichdi or rice, dal or kadhi, roti, papad or khichiya, boondi raita, ghar ka achaar, ghee gur churma.', 'आज की सब्ज़ियाँ (गट्टा, राबोड़ी, जो बाज़ार में मिला), जोधपुरी खिचड़ी या चावल, दाल या कढ़ी, रोटी, पापड़ या खीचिया, बूंदी रायता, घर का अचार, घी-गुड़ चूरमा।'],
  'Dal Baati Churma': ['Eat until you feel good. That is the only correct portion.', 'दाल, बाटी, चूरमा — जितना मन करे उतना। मेहमान को पेट भर खिलाना है।'],
  'Dal Dhokli': ['The underrated gem of Jodhpur. Soft wheat ribbons simmered in the dal.', 'आटे की नरम पट्टियाँ (ढोकली) दाल में पकी हुई।'],
  'Dal Khichdi': ['Rice, dal, ghee, and not much else on purpose. With dahi and pickle.', 'चावल, दाल, घी — जान-बूझकर सादी। साथ में दही और अचार।'],
  'Masala Khichiya': KHICHIYA,
  'Masala Papad': KHICHIYA,
  'Dal Chawal': ['The plainest good thing in this house.', 'सादा दाल चावल।'],
  'Mix Veg Pakoda': ['Best with rain, chai, or no reason at all.', 'मिक्स सब्ज़ी के पकोड़े।'],
  'Mineral water': ['One sealed bottle. Order as many as you like.', 'एक सील बंद पानी की बोतल।'],
};

export const MENU = Object.create(null);
for (const [section, items] of SECTIONS) {
  for (const [name, price, hi, notice] of items) MENU[name] = { name, price, hi, notice: notice || 0, section };
}
