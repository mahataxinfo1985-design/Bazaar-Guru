/**
 * Verified Indian WCO/CBIC Harmonized System of Nomenclature (HSN) Chapters (01-99)
 * and Core GST Tariff Headings & SAC Service Headings.
 *
 * IMPORTANT:
 * - Only authentic CBIC/WCO classifications are included here.
 * - GST rates are NOT inferred or enforced from this table.
 * - Full 8-digit tariff coverage (20,000+ entries) requires loading an official CBIC CSV/JSON
 *   file through server/hsn/hsnDatasetLoader.ts (reported explicitly in /api/hsn/stats).
 */

export interface HsnMasterRecord {
  code: string;
  codeType: 'HSN' | 'SAC';
  chapter: string;
  heading: string | null;
  subheading: string | null;
  tariffItem: string | null;
  description: string;
  parentCode: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  isActive: boolean;
  source: string;
  datasetVersion: string;
}

export const HSN_DATASET_VERSION = 'CBIC-GST-CORE-2026.1';
export const HSN_DATASET_SOURCE = 'CBIC GST Tariff Schedule (WCO HS Chapters 01-98 + SAC Chapter 99 & Core Tariff Headings)';
export const DEFAULT_EFFECTIVE_FROM = '2017-07-01';

// Official 2-digit WCO / Indian Customs Tariff Chapters (01-98, excluding reserved 77, plus SAC 99)
const CHAPTERS: Array<[string, string, 'HSN' | 'SAC']> = [
  ['01', 'Live animals', 'HSN'],
  ['02', 'Meat and edible meat offal', 'HSN'],
  ['03', 'Fish and crustaceans, molluscs and other aquatic invertebrates', 'HSN'],
  ['04', 'Dairy produce; birds eggs; natural honey; edible products of animal origin', 'HSN'],
  ['05', 'Products of animal origin, not elsewhere specified or included', 'HSN'],
  ['06', 'Live trees and other plants; bulbs, roots and the like; cut flowers and ornamental foliage', 'HSN'],
  ['07', 'Edible vegetables and certain roots and tubers', 'HSN'],
  ['08', 'Edible fruit and nuts; peel of citrus fruit or melons', 'HSN'],
  ['09', 'Coffee, tea, mate and spices', 'HSN'],
  ['10', 'Cereals', 'HSN'],
  ['11', 'Products of the milling industry; malt; starches; inulin; wheat gluten', 'HSN'],
  ['12', 'Oil seeds and oleaginous fruits; miscellaneous grains, seeds and fruit; industrial or medicinal plants; straw and fodder', 'HSN'],
  ['13', 'Lac; gums, resins and other vegetable saps and extracts', 'HSN'],
  ['14', 'Vegetable plaiting materials; vegetable products not elsewhere specified or included', 'HSN'],
  ['15', 'Animal, vegetable or microbial fats and oils and their cleavage products; prepared edible fats', 'HSN'],
  ['16', 'Preparations of meat, of fish, of crustaceans, molluscs or other aquatic invertebrates, or of insects', 'HSN'],
  ['17', 'Sugars and sugar confectionery', 'HSN'],
  ['18', 'Cocoa and cocoa preparations', 'HSN'],
  ['19', 'Preparations of cereals, flour, starch or milk; pastrycooks products', 'HSN'],
  ['20', 'Preparations of vegetables, fruit, nuts or other parts of plants', 'HSN'],
  ['21', 'Miscellaneous edible preparations', 'HSN'],
  ['22', 'Beverages, spirits and vinegar', 'HSN'],
  ['23', 'Residues and waste from the food industries; prepared animal fodder', 'HSN'],
  ['24', 'Tobacco and manufactured tobacco substitutes', 'HSN'],
  ['25', 'Salt; sulphur; earths and stone; plastering materials, lime and cement', 'HSN'],
  ['26', 'Ores, slag and ash', 'HSN'],
  ['27', 'Mineral fuels, mineral oils and products of their distillation; bituminous substances; mineral waxes', 'HSN'],
  ['28', 'Inorganic chemicals; organic or inorganic compounds of precious metals', 'HSN'],
  ['29', 'Organic chemicals', 'HSN'],
  ['30', 'Pharmaceutical products', 'HSN'],
  ['31', 'Fertilisers', 'HSN'],
  ['32', 'Tanning or dyeing extracts; tannins and their derivatives; dyes, pigments, paints and varnishes', 'HSN'],
  ['33', 'Essential oils and resinoids; perfumery, cosmetic or toilet preparations', 'HSN'],
  ['34', 'Soap, organic surface-active agents, washing preparations, lubricating preparations, waxes', 'HSN'],
  ['35', 'Albuminoidal substances; modified starches; glues; enzymes', 'HSN'],
  ['36', 'Explosives; pyrotechnic products; matches; pyrophoric alloys', 'HSN'],
  ['37', 'Photographic or cinematographic goods', 'HSN'],
  ['38', 'Miscellaneous chemical products', 'HSN'],
  ['39', 'Plastics and articles thereof', 'HSN'],
  ['40', 'Rubber and articles thereof', 'HSN'],
  ['41', 'Raw hides and skins (other than furskins) and leather', 'HSN'],
  ['42', 'Articles of leather; saddlery and harness; travel goods, handbags and similar containers', 'HSN'],
  ['43', 'Furskins and artificial fur; manufactures thereof', 'HSN'],
  ['44', 'Wood and articles of wood; wood charcoal', 'HSN'],
  ['45', 'Cork and articles of cork', 'HSN'],
  ['46', 'Manufactures of straw, of esparto or of other plaiting materials; basketware and wickerwork', 'HSN'],
  ['47', 'Pulp of wood or of other fibrous cellulosic material; recovered (waste and scrap) paper or paperboard', 'HSN'],
  ['48', 'Paper and paperboard; articles of paper pulp, of paper or of paperboard', 'HSN'],
  ['49', 'Printed books, newspapers, pictures and other products of the printing industry; manuscripts', 'HSN'],
  ['50', 'Silk', 'HSN'],
  ['51', 'Wool, fine or coarse animal hair; horsehair yarn and woven fabric', 'HSN'],
  ['52', 'Cotton', 'HSN'],
  ['53', 'Other vegetable textile fibres; paper yarn and woven fabrics of paper yarn', 'HSN'],
  ['54', 'Man-made filaments; strip and the like of man-made textile materials', 'HSN'],
  ['55', 'Man-made staple fibres', 'HSN'],
  ['56', 'Wadding, felt and nonwovens; special yarns; twine, cordage, ropes and cables', 'HSN'],
  ['57', 'Carpets and other textile floor coverings', 'HSN'],
  ['58', 'Special woven fabrics; tufted textile fabrics; lace; tapestries; trimmings; embroidery', 'HSN'],
  ['59', 'Impregnated, coated, covered or laminated textile fabrics; textile articles for industrial use', 'HSN'],
  ['60', 'Knitted or crocheted fabrics', 'HSN'],
  ['61', 'Articles of apparel and clothing accessories, knitted or crocheted', 'HSN'],
  ['62', 'Articles of apparel and clothing accessories, not knitted or crocheted', 'HSN'],
  ['63', 'Other made-up textile articles; sets; worn clothing and worn textile articles; rags', 'HSN'],
  ['64', 'Footwear, gaiters and the like; parts of such articles', 'HSN'],
  ['65', 'Headgear and parts thereof', 'HSN'],
  ['66', 'Umbrellas, sun umbrellas, walking-sticks, seat-sticks, whips, riding-crops', 'HSN'],
  ['67', 'Prepared feathers and down; artificial flowers; articles of human hair', 'HSN'],
  ['68', 'Articles of stone, plaster, cement, asbestos, mica or similar materials', 'HSN'],
  ['69', 'Ceramic products', 'HSN'],
  ['70', 'Glass and glassware', 'HSN'],
  ['71', 'Natural or cultured pearls, precious or semi-precious stones, precious metals and articles thereof; imitation jewellery', 'HSN'],
  ['72', 'Iron and steel', 'HSN'],
  ['73', 'Articles of iron or steel', 'HSN'],
  ['74', 'Copper and articles thereof', 'HSN'],
  ['75', 'Nickel and articles thereof', 'HSN'],
  ['76', 'Aluminium and articles thereof', 'HSN'],
  ['78', 'Lead and articles thereof', 'HSN'],
  ['79', 'Zinc and articles thereof', 'HSN'],
  ['80', 'Tin and articles thereof', 'HSN'],
  ['81', 'Other base metals; cermets; articles thereof', 'HSN'],
  ['82', 'Tools, implements, cutlery, spoons and forks, of base metal; parts thereof', 'HSN'],
  ['83', 'Miscellaneous articles of base metal', 'HSN'],
  ['84', 'Nuclear reactors, boilers, machinery and mechanical appliances; parts thereof', 'HSN'],
  ['85', 'Electrical machinery and equipment and parts thereof; sound recorders and reproducers, television', 'HSN'],
  ['86', 'Railway or tramway locomotives, rolling-stock and parts thereof', 'HSN'],
  ['87', 'Vehicles other than railway or tramway rolling-stock, and parts and accessories thereof', 'HSN'],
  ['88', 'Aircraft, spacecraft, and parts thereof', 'HSN'],
  ['89', 'Ships, boats and floating structures', 'HSN'],
  ['90', 'Optical, photographic, cinematographic, measuring, checking, precision, medical or surgical instruments', 'HSN'],
  ['91', 'Clocks and watches and parts thereof', 'HSN'],
  ['92', 'Musical instruments; parts and accessories of such articles', 'HSN'],
  ['93', 'Arms and ammunition; parts and accessories thereof', 'HSN'],
  ['94', 'Furniture; bedding, mattresses, mattress supports, cushions; lamps and lighting fittings', 'HSN'],
  ['95', 'Toys, games and sports requisites; parts and accessories thereof', 'HSN'],
  ['96', 'Miscellaneous manufactured articles', 'HSN'],
  ['97', 'Works of art, collectors pieces and antiques', 'HSN'],
  ['98', 'Project imports; laboratory chemicals; passengers baggage; personal importations', 'HSN'],
  ['99', 'Services Accounting Code (SAC) — All Services', 'SAC'],
];

// Official CBIC 4-digit, 6-digit, and 8-digit HSN / SAC Headings & Tariff Items
const SPECIFIC_CODES: Array<[string, string, 'HSN' | 'SAC']> = [
  // Agriculture, Dairy & Food Products
  ['0401', 'Milk and cream, not concentrated nor containing added sugar or other sweetening matter', 'HSN'],
  ['0402', 'Milk and cream, concentrated or containing added sugar or other sweetening matter', 'HSN'],
  ['0405', 'Butter and other fats and oils derived from milk; dairy spreads', 'HSN'],
  ['0406', 'Cheese and curd', 'HSN'],
  ['0409', 'Natural honey', 'HSN'],
  ['0701', 'Potatoes, fresh or chilled', 'HSN'],
  ['0702', 'Tomatoes, fresh or chilled', 'HSN'],
  ['0703', 'Onions, shallots, garlic, leeks and other alliaceous vegetables', 'HSN'],
  ['0713', 'Dried leguminous vegetables, shelled, whether or not skinned or split', 'HSN'],
  ['0901', 'Coffee, whether or not roasted or decaffeinated; coffee husks and skins', 'HSN'],
  ['0902', 'Tea, whether or not flavoured', 'HSN'],
  ['0904', 'Pepper of the genus Piper; dried or crushed or ground fruits of the genus Capsicum', 'HSN'],
  ['0910', 'Ginger, saffron, turmeric (curcuma), thyme, bay leaves, curry and other spices', 'HSN'],
  ['1001', 'Wheat and meslin', 'HSN'],
  ['1006', 'Rice', 'HSN'],
  ['100630', 'Semi-milled or wholly milled rice, whether or not polished or glazed', 'HSN'],
  ['1101', 'Wheat or meslin flour', 'HSN'],
  ['1102', 'Cereal flours other than of wheat or meslin', 'HSN'],
  ['1507', 'Soya-bean oil and its fractions, whether or not refined', 'HSN'],
  ['1511', 'Palm oil and its fractions, whether or not refined', 'HSN'],
  ['1512', 'Sunflower-seed, safflower or cotton-seed oil and fractions thereof', 'HSN'],
  ['1514', 'Rape, colza or mustard oil and fractions thereof, whether or not refined', 'HSN'],
  ['1701', 'Cane or beet sugar and chemically pure sucrose, in solid form', 'HSN'],
  ['1704', 'Sugar confectionery (including white chocolate), not containing cocoa', 'HSN'],
  ['1806', 'Chocolate and other food preparations containing cocoa', 'HSN'],
  ['1901', 'Malt extract; food preparations of flour, groats, meal, starch or malt extract', 'HSN'],
  ['1902', 'Pasta, whether or not cooked or stuffed', 'HSN'],
  ['1905', 'Bread, pastry, cakes, biscuits and other bakers wares', 'HSN'],
  ['2009', 'Fruit or nut juices (including grape must) and vegetable juices', 'HSN'],
  ['2103', 'Sauces and preparations therefor; mixed condiments and mixed seasonings', 'HSN'],
  ['2106', 'Food preparations not elsewhere specified or included', 'HSN'],
  ['2201', 'Waters, including natural or artificial mineral waters and aerated waters, not containing added sugar', 'HSN'],
  ['2202', 'Waters, including mineral waters and aerated waters, containing added sugar or flavour', 'HSN'],
  ['2402', 'Cigars, cheroots, cigarillos and cigarettes, of tobacco or of tobacco substitutes', 'HSN'],

  // Minerals, Chemicals, Pharmaceuticals, Plastics & Rubber
  ['2501', 'Salt (including table salt and denatured salt) and pure sodium chloride', 'HSN'],
  ['2523', 'Portland cement, aluminous cement, slag cement and similar hydraulic cements', 'HSN'],
  ['2710', 'Petroleum oils and oils obtained from bituminous minerals, other than crude', 'HSN'],
  ['2711', 'Petroleum gases and other gaseous hydrocarbons', 'HSN'],
  ['3004', 'Medicaments (excluding goods of heading 3002, 3005 or 3006) in measured doses', 'HSN'],
  ['3005', 'Wadding, gauze, bandages and similar articles impregnated or coated with pharmaceutical substances', 'HSN'],
  ['3208', 'Paints and varnishes based on synthetic polymers or chemically modified natural polymers', 'HSN'],
  ['3304', 'Beauty or make-up preparations and preparations for the care of the skin', 'HSN'],
  ['3305', 'Preparations for use on the hair', 'HSN'],
  ['3306', 'Preparations for oral or dental hygiene, including denture fixative pastes', 'HSN'],
  ['3401', 'Soap; organic surface-active products and preparations for use as soap', 'HSN'],
  ['3402', 'Organic surface-active agents; washing preparations and cleaning preparations', 'HSN'],
  ['3808', 'Insecticides, rodenticides, fungicides, herbicides and disinfectants', 'HSN'],
  ['3917', 'Tubes, pipes and hoses, and fittings therefor, of plastics', 'HSN'],
  ['3923', 'Articles for the conveyance or packing of goods, of plastics; stoppers, lids, caps', 'HSN'],
  ['3924', 'Tableware, kitchenware, other household articles and hygienic or toilet articles, of plastics', 'HSN'],
  ['3926', 'Other articles of plastics and articles of other materials of headings 3901 to 3914', 'HSN'],
  ['4001', 'Natural rubber, balata, gutta-percha, guayule, chicle and similar natural gums', 'HSN'],
  ['4002', 'Synthetic rubber and factice derived from oils, in primary forms', 'HSN'],
  ['4008', 'Plates, sheets, strip, rods and profile shapes, of vulcanised rubber other than hard rubber', 'HSN'],
  ['4009', 'Tubes, pipes and hoses, of vulcanised rubber other than hard rubber', 'HSN'],
  ['4010', 'Conveyor or transmission belts or belting, of vulcanised rubber', 'HSN'],
  ['4011', 'New pneumatic tyres, of rubber', 'HSN'],
  ['4013', 'Inner tubes, of rubber', 'HSN'],
  ['4016', 'Other articles of vulcanised rubber other than hard rubber (gaskets, washers, seals, mounts)', 'HSN'],
  ['401693', 'Gaskets, washers and other seals of vulcanised rubber', 'HSN'],
  ['40169320', 'Rubber rings (O-ring) of vulcanised rubber', 'HSN'],
  ['401699', 'Other articles of vulcanised rubber, nes', 'HSN'],

  // Paper, Printing, Textiles, Apparel, Footwear & Precious Metals
  ['4202', 'Trunks, suit-cases, vanity-cases, executive-cases, brief-cases, school satchels, handbags', 'HSN'],
  ['4412', 'Plywood, veneered panels and similar laminated wood', 'HSN'],
  ['4802', 'Uncoated paper and paperboard, of a kind used for writing, printing or graphic purposes', 'HSN'],
  ['4819', 'Cartons, boxes, cases, bags and other packing containers, of paper or paperboard', 'HSN'],
  ['4820', 'Registers, account books, note books, order books, receipt books, letter pads, diaries', 'HSN'],
  ['4901', 'Printed books, brochures, leaflets and similar printed matter', 'HSN'],
  ['5208', 'Woven fabrics of cotton, containing 85% or more by weight of cotton', 'HSN'],
  ['6109', 'T-shirts, singlets and other vests, knitted or crocheted', 'HSN'],
  ['6203', 'Mens or boys suits, ensembles, jackets, blazers, trousers', 'HSN'],
  ['6204', 'Womens or girls suits, ensembles, jackets, dresses, skirts, trousers', 'HSN'],
  ['6403', 'Footwear with outer soles of rubber, plastics, leather and uppers of leather', 'HSN'],
  ['6404', 'Footwear with outer soles of rubber, plastics, leather and uppers of textile materials', 'HSN'],
  ['6907', 'Ceramic flags and paving, hearth or wall tiles', 'HSN'],
  ['7013', 'Glassware of a kind used for table, kitchen, toilet, office, indoor decoration', 'HSN'],
  ['7102', 'Diamonds, whether or not worked, but not mounted or set', 'HSN'],
  ['7108', 'Gold (including gold plated with platinum) unwrought or in semi-manufactured forms', 'HSN'],
  ['7113', 'Articles of jewellery and parts thereof, of precious metal', 'HSN'],

  // Metals, Machinery, Electronics & Vehicles
  ['7214', 'Other bars and rods of iron or non-alloy steel, not further worked than forged or hot-rolled', 'HSN'],
  ['7306', 'Other tubes, pipes and hollow profiles of iron or steel', 'HSN'],
  ['7318', 'Screws, bolts, nuts, coach screws, screw hooks, rivets, cotters, washers of iron or steel', 'HSN'],
  ['7323', 'Table, kitchen or other household articles and parts thereof, of iron or steel', 'HSN'],
  ['7615', 'Table, kitchen or other household articles and parts thereof, of aluminium', 'HSN'],
  ['8205', 'Hand tools not elsewhere specified; blow lamps; vices, clamps', 'HSN'],
  ['8301', 'Padlocks and locks, clasps and frames with clasps, keys, of base metal', 'HSN'],
  ['8414', 'Air or vacuum pumps, air or other gas compressors and fans; ventilating or recycling hoods', 'HSN'],
  ['8415', 'Air conditioning machines, comprising a motor-driven fan and elements for changing temperature', 'HSN'],
  ['8418', 'Refrigerators, freezers and other refrigerating or freezing equipment', 'HSN'],
  ['8443', 'Printing machinery used for printing; printers, copying machines and facsimile machines', 'HSN'],
  ['8471', 'Automatic data processing machines and units thereof (Computers, Laptops, Tablets)', 'HSN'],
  ['847130', 'Portable automatic data processing machines (Laptops/Notebooks), weighing not more than 10 kg', 'HSN'],
  ['84713010', 'Personal computer (Laptops/Notebooks)', 'HSN'],
  ['8473', 'Parts and accessories suitable for use with machines of heading 8470 to 8472', 'HSN'],
  ['8482', 'Ball or roller bearings', 'HSN'],
  ['8501', 'Electric motors and generators (excluding generating sets)', 'HSN'],
  ['8504', 'Electrical transformers, static converters (UPS, adapters) and inductors', 'HSN'],
  ['8507', 'Electric accumulators, including separators therefor (Batteries)', 'HSN'],
  ['8516', 'Electric instantaneous or storage water heaters; electro-thermic domestic appliances', 'HSN'],
  ['8517', 'Telephone sets, smartphones and other apparatus for transmission or reception of voice, images or data', 'HSN'],
  ['851713', 'Smartphones', 'HSN'],
  ['8528', 'Monitors and projectors, not incorporating television reception apparatus; television receivers', 'HSN'],
  ['8536', 'Electrical apparatus for switching or protecting electrical circuits (Switches, Sockets, MCBs)', 'HSN'],
  ['8539', 'Electric filament or discharge lamps; LED lamps', 'HSN'],
  ['8544', 'Insulated wire, cable and other insulated electric conductors; optical fibre cables', 'HSN'],
  ['8703', 'Motor cars and other motor vehicles principally designed for the transport of persons', 'HSN'],
  ['8708', 'Parts and accessories of motor vehicles of headings 8701 to 8705', 'HSN'],
  ['8711', 'Motorcycles (including mopeds) and cycles fitted with an auxiliary motor', 'HSN'],

  // Instruments, Furniture & Misc
  ['9018', 'Instruments and appliances used in medical, surgical, dental or veterinary sciences', 'HSN'],
  ['9021', 'Orthopaedic appliances, splints, hearing aids, pacemakers', 'HSN'],
  ['9401', 'Seats (other than those of heading 9402) and parts thereof', 'HSN'],
  ['9403', 'Other furniture and parts thereof', 'HSN'],
  ['9404', 'Mattress supports; articles of bedding and similar furnishing (mattresses, quilts, pillows)', 'HSN'],
  ['9405', 'Luminaires and lighting fittings including searchlights and spotlights', 'HSN'],
  ['9608', 'Ball point pens; felt tipped and other porous-tipped pens and markers; fountain pens', 'HSN'],

  // Official SAC (Services Accounting Codes - Chapter 99)
  ['9954', 'Construction services', 'SAC'],
  ['9961', 'Services in wholesale trade', 'SAC'],
  ['9962', 'Services in retail trade', 'SAC'],
  ['9963', 'Accommodation, food and beverage services', 'SAC'],
  ['9964', 'Passenger transport services', 'SAC'],
  ['9965', 'Goods transport services', 'SAC'],
  ['9966', 'Rental services of transport vehicles', 'SAC'],
  ['9967', 'Supporting services in transport', 'SAC'],
  ['9968', 'Postal and courier services', 'SAC'],
  ['9971', 'Financial and related services', 'SAC'],
  ['9972', 'Real estate services', 'SAC'],
  ['9973', 'Leasing or rental services without operator', 'SAC'],
  ['9981', 'Research and development services', 'SAC'],
  ['9982', 'Legal and accounting services', 'SAC'],
  ['998222', 'Accounting, auditing and bookkeeping services', 'SAC'],
  ['9983', 'Other professional, technical and business services', 'SAC'],
  ['998313', 'Information technology (IT) consulting and support services', 'SAC'],
  ['998314', 'Information technology (IT) design and development services', 'SAC'],
  ['9984', 'Telecommunications, broadcasting and information supply services', 'SAC'],
  ['9985', 'Support services (employment, security, cleaning, packaging)', 'SAC'],
  ['9986', 'Support services to agriculture, hunting, forestry, fishing, mining and utilities', 'SAC'],
  ['9987', 'Maintenance, repair and installation services (except construction)', 'SAC'],
  ['9988', 'Manufacturing services on physical inputs (job work)', 'SAC'],
  ['9991', 'Public administration and other services provided to the community', 'SAC'],
  ['9992', 'Education services', 'SAC'],
  ['9993', 'Human health and social care services', 'SAC'],
  ['9996', 'Recreational, cultural and sporting services', 'SAC'],
  ['9997', 'Other services (domestic, washing/dry-cleaning, beauty, funeral)', 'SAC'],
];

export function buildCuratedHsnDataset(): HsnMasterRecord[] {
  const map = new Map<string, HsnMasterRecord>();

  for (const [ch, desc, codeType] of CHAPTERS) {
    map.set(ch, {
      code: ch,
      codeType,
      chapter: ch,
      heading: null,
      subheading: null,
      tariffItem: null,
      description: desc,
      parentCode: null,
      effectiveFrom: DEFAULT_EFFECTIVE_FROM,
      effectiveTo: null,
      isActive: true,
      source: HSN_DATASET_SOURCE,
      datasetVersion: HSN_DATASET_VERSION,
    });
  }

  for (const [code, desc, codeType] of SPECIFIC_CODES) {
    const chapter = code.substring(0, 2);
    const heading = code.length >= 4 ? code.substring(0, 4) : null;
    const subheading = code.length >= 6 ? code.substring(0, 6) : null;
    const tariffItem = code.length === 8 ? code : null;

    let parentCode: string | null = chapter;
    if (code.length === 8) parentCode = code.substring(0, 6);
    else if (code.length === 6) parentCode = code.substring(0, 4);
    else if (code.length === 4) parentCode = chapter;

    map.set(code, {
      code,
      codeType,
      chapter,
      heading,
      subheading,
      tariffItem,
      description: desc,
      parentCode,
      effectiveFrom: DEFAULT_EFFECTIVE_FROM,
      effectiveTo: null,
      isActive: true,
      source: HSN_DATASET_SOURCE,
      datasetVersion: HSN_DATASET_VERSION,
    });
  }

  return Array.from(map.values());
}
