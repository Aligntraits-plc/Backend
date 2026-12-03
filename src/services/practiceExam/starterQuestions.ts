/*
  Starter practice questions, written by AlignTraits to the JAMB and WAEC syllabuses
  (not copied from past papers). They let the feature work on day one; add many more from
  Admin with the questions CSV. exam "BOTH" means the question suits JAMB and WAEC.
  answer is the index of the correct option (0 = A). difficulty: 1 easy, 2 medium, 3 hard.
*/
export type StarterQuestion = {
  subject: string;
  topic: string;
  difficulty: 1 | 2 | 3;
  stem: string;
  options: [string, string, string, string];
  answer: 0 | 1 | 2 | 3;
  explanation: string;
  oftenTested?: boolean;
};

export const STARTER_QUESTIONS: StarterQuestion[] = [
  /* ---------- Use of English ---------- */
  { subject: 'English', topic: 'Lexis and structure', difficulty: 1, oftenTested: true, stem: 'Choose the word nearest in meaning to the underlined word: The manager was very FRUGAL with the company\'s money.', options: ['careless', 'thrifty', 'generous', 'honest'], answer: 1, explanation: 'Frugal means careful not to waste money, so "thrifty" is closest.' },
  { subject: 'English', topic: 'Lexis and structure', difficulty: 1, oftenTested: true, stem: 'Choose the word opposite in meaning to the underlined word: Her answer was BRIEF.', options: ['short', 'lengthy', 'clear', 'rude'], answer: 1, explanation: 'Brief means short, so the opposite is "lengthy".' },
  { subject: 'English', topic: 'Grammar', difficulty: 1, oftenTested: true, stem: 'Choose the option that best completes the sentence: Neither the teacher nor the students ____ in the hall.', options: ['was', 'is', 'were', 'has been'], answer: 2, explanation: 'With "neither ... nor", the verb agrees with the nearer subject, "students", which is plural: "were".' },
  { subject: 'English', topic: 'Grammar', difficulty: 2, stem: 'Choose the option that best completes the sentence: If I ____ you, I would apologise.', options: ['am', 'was being', 'were', 'had been being'], answer: 2, explanation: 'Imagined present situations use the subjunctive "were" for all persons: "If I were you".' },
  { subject: 'English', topic: 'Grammar', difficulty: 2, stem: 'Choose the correct question tag: You have finished the assignment, ____?', options: ["haven't you", "didn't you", "don't you", 'have you'], answer: 0, explanation: 'A positive statement with "have" takes a negative tag with "have": "haven\'t you?"' },
  { subject: 'English', topic: 'Idioms', difficulty: 2, oftenTested: true, stem: 'What does the idiom mean? "After the argument, they decided to bury the hatchet."', options: ['to hide their weapons', 'to make peace', 'to start a farm', 'to go to court'], answer: 1, explanation: 'To bury the hatchet means to stop quarrelling and make peace.' },
  { subject: 'English', topic: 'Lexis and structure', difficulty: 2, stem: 'Choose the correctly spelt word.', options: ['accomodation', 'accommodation', 'acommodation', 'accommodasion'], answer: 1, explanation: '"Accommodation" has a double c and a double m.' },
  { subject: 'English', topic: 'Oral English', difficulty: 2, oftenTested: true, stem: 'Which word has the same vowel sound as the one in "seat"?', options: ['sit', 'set', 'key', 'sat'], answer: 2, explanation: '"Seat" and "key" share the long /i:/ sound. "Sit" has the short /ɪ/.' },
  { subject: 'English', topic: 'Oral English', difficulty: 3, stem: 'Which syllable is stressed in "photography"?', options: ['pho', 'to', 'gra', 'phy'], answer: 1, explanation: 'It is pronounced pho-TO-gra-phy, with the stress on the second syllable.' },
  { subject: 'English', topic: 'Grammar', difficulty: 3, stem: 'Choose the option that best completes the sentence: The committee ____ divided over the new rules, so the members voted differently.', options: ['was', 'were', 'is', 'has'], answer: 1, explanation: 'When a collective noun refers to members acting separately, a plural verb is used: "were divided".' },

  /* ---------- Mathematics ---------- */
  { subject: 'Mathematics', topic: 'Number and numeration', difficulty: 1, oftenTested: true, stem: 'Simplify 2^3 × 2^4.', options: ['2^7', '2^12', '4^7', '4^12'], answer: 0, explanation: 'When multiplying powers of the same base, add the indices: 3 + 4 = 7.' },
  { subject: 'Mathematics', topic: 'Number and numeration', difficulty: 1, stem: 'Express 0.00045 in standard form.', options: ['4.5 × 10^-4', '4.5 × 10^-3', '45 × 10^-5', '4.5 × 10^4'], answer: 0, explanation: 'Move the decimal point 4 places to the right: 4.5 × 10^-4.' },
  { subject: 'Mathematics', topic: 'Algebra', difficulty: 1, oftenTested: true, stem: 'Solve for x: 3x - 7 = 11.', options: ['3', '6', '4/3', '18'], answer: 1, explanation: '3x = 18, so x = 6.' },
  { subject: 'Mathematics', topic: 'Algebra', difficulty: 2, oftenTested: true, stem: 'Find the roots of x^2 - 5x + 6 = 0.', options: ['2 and 3', '-2 and -3', '1 and 6', '-1 and 6'], answer: 0, explanation: 'x^2 - 5x + 6 = (x - 2)(x - 3), so x = 2 or x = 3.' },
  { subject: 'Mathematics', topic: 'Number and numeration', difficulty: 2, oftenTested: true, stem: 'Evaluate log₁₀ 1000.', options: ['2', '3', '10', '100'], answer: 1, explanation: '10^3 = 1000, so log₁₀ 1000 = 3.' },
  { subject: 'Mathematics', topic: 'Statistics', difficulty: 1, stem: 'Find the mean of 4, 7, 9, 10 and 15.', options: ['9', '9.5', '10', '45'], answer: 0, explanation: 'The total is 45 and there are 5 numbers: 45 ÷ 5 = 9.' },
  { subject: 'Mathematics', topic: 'Statistics', difficulty: 2, stem: 'A bag holds 3 red and 5 blue balls. One ball is picked at random. What is the probability that it is red?', options: ['3/5', '3/8', '5/8', '1/3'], answer: 1, explanation: '3 of the 8 balls are red, so the probability is 3/8.' },
  { subject: 'Mathematics', topic: 'Geometry and trigonometry', difficulty: 2, stem: 'Each interior angle of a regular hexagon is', options: ['108°', '120°', '135°', '144°'], answer: 1, explanation: 'Interior angles of a hexagon add up to (6 - 2) × 180° = 720°, and 720° ÷ 6 = 120°.' },
  { subject: 'Mathematics', topic: 'Geometry and trigonometry', difficulty: 2, stem: 'A right-angled triangle has sides of 6 cm and 8 cm around the right angle. How long is its hypotenuse?', options: ['10 cm', '12 cm', '14 cm', '48 cm'], answer: 0, explanation: '√(6² + 8²) = √100 = 10 cm.' },
  { subject: 'Mathematics', topic: 'Calculus', difficulty: 3, stem: 'If y = 3x^2 + 2x, find dy/dx.', options: ['6x + 2', '3x + 2', '6x^2 + 2', '6x'], answer: 0, explanation: 'Differentiate each term: 3x^2 gives 6x, and 2x gives 2.' },

  /* ---------- Physics ---------- */
  { subject: 'Physics', topic: 'Measurement and units', difficulty: 1, oftenTested: true, stem: 'The SI unit of force is the', options: ['joule', 'watt', 'newton', 'pascal'], answer: 2, explanation: 'Force is measured in newtons (N): 1 N = 1 kg m/s².' },
  { subject: 'Physics', topic: 'Motion', difficulty: 2, oftenTested: true, stem: 'A car speeds up from rest to 20 m/s in 5 s. What is its acceleration?', options: ['4 m/s²', '5 m/s²', '25 m/s²', '100 m/s²'], answer: 0, explanation: 'a = change in velocity ÷ time = 20 ÷ 5 = 4 m/s².' },
  { subject: 'Physics', topic: 'Energy and work', difficulty: 2, stem: 'A 2 kg mass is lifted 5 m. Taking g = 10 m/s², how much potential energy does it gain?', options: ['10 J', '50 J', '100 J', '1000 J'], answer: 2, explanation: 'PE = mgh = 2 × 10 × 5 = 100 J.' },
  { subject: 'Physics', topic: 'Electricity', difficulty: 1, oftenTested: true, stem: 'A 12 V battery drives a current of 3 A through a resistor. What is the resistance?', options: ['4 Ω', '9 Ω', '15 Ω', '36 Ω'], answer: 0, explanation: 'Ohm\'s law: R = V ÷ I = 12 ÷ 3 = 4 Ω.' },
  { subject: 'Physics', topic: 'Electricity', difficulty: 2, stem: 'Two 6 Ω resistors are connected in parallel. What is their combined resistance?', options: ['3 Ω', '6 Ω', '12 Ω', '36 Ω'], answer: 0, explanation: '1/R = 1/6 + 1/6 = 1/3, so R = 3 Ω.' },
  { subject: 'Physics', topic: 'Waves', difficulty: 2, oftenTested: true, stem: 'A wave has a frequency of 50 Hz and a wavelength of 2 m. What is its speed?', options: ['25 m/s', '52 m/s', '100 m/s', '0.04 m/s'], answer: 2, explanation: 'v = fλ = 50 × 2 = 100 m/s.' },
  { subject: 'Physics', topic: 'Heat', difficulty: 2, stem: 'Heat passes through a metal rod mainly by', options: ['convection', 'conduction', 'radiation', 'evaporation'], answer: 1, explanation: 'In solids, heat passes from particle to particle by conduction.' },
  { subject: 'Physics', topic: 'Light', difficulty: 1, stem: 'The bending of light as it passes from air into water is called', options: ['reflection', 'refraction', 'diffraction', 'dispersion'], answer: 1, explanation: 'Light changes speed between materials and bends: refraction.' },
  { subject: 'Physics', topic: 'Measurement and units', difficulty: 1, stem: 'Which of these is a vector quantity?', options: ['mass', 'speed', 'velocity', 'time'], answer: 2, explanation: 'Velocity has both size and direction, so it is a vector.' },
  { subject: 'Physics', topic: 'Modern physics', difficulty: 3, stem: 'A radioactive sample has a half-life of 3 days. What fraction of it is left after 9 days?', options: ['1/3', '1/6', '1/8', '1/9'], answer: 2, explanation: '9 days is 3 half-lives: 1/2 × 1/2 × 1/2 = 1/8.' },

  /* ---------- Chemistry ---------- */
  { subject: 'Chemistry', topic: 'Atomic structure', difficulty: 1, oftenTested: true, stem: 'The atomic number of an element is the number of', options: ['neutrons in its nucleus', 'protons in its nucleus', 'protons and neutrons', 'electron shells'], answer: 1, explanation: 'The atomic number is the number of protons in the nucleus.' },
  { subject: 'Chemistry', topic: 'Acids, bases and salts', difficulty: 1, oftenTested: true, stem: 'A solution with a pH of 2 is', options: ['strongly acidic', 'weakly acidic', 'neutral', 'alkaline'], answer: 0, explanation: 'pH below 7 is acidic, and the lower it is, the stronger the acid.' },
  { subject: 'Chemistry', topic: 'Chemical bonding', difficulty: 2, stem: 'Sodium chloride is held together by', options: ['covalent bonds', 'ionic bonds', 'metallic bonds', 'hydrogen bonds'], answer: 1, explanation: 'Sodium gives an electron to chlorine, forming ions held by ionic bonds.' },
  { subject: 'Chemistry', topic: 'Stoichiometry', difficulty: 2, oftenTested: true, stem: 'How many moles are in 36 g of water? (H = 1, O = 16)', options: ['1', '2', '3', '18'], answer: 1, explanation: 'The molar mass of H₂O is 18 g/mol: 36 ÷ 18 = 2 moles.' },
  { subject: 'Chemistry', topic: 'Periodic table', difficulty: 1, stem: 'Elements in the same group of the periodic table have the same number of', options: ['protons', 'neutrons', 'outer shell electrons', 'electron shells'], answer: 2, explanation: 'Group members share the same number of valence (outer) electrons.' },
  { subject: 'Chemistry', topic: 'Separation techniques', difficulty: 1, stem: 'The best way to get salt back from salt water is', options: ['filtration', 'evaporation', 'decantation', 'sublimation'], answer: 1, explanation: 'Heating removes the water and leaves the salt behind.' },
  { subject: 'Chemistry', topic: 'Organic chemistry', difficulty: 2, oftenTested: true, stem: 'The general formula of the alkanes is', options: ['CₙH₂ₙ', 'CₙH₂ₙ₊₂', 'CₙH₂ₙ₋₂', 'CₙH₂ₙOH'], answer: 1, explanation: 'Alkanes are saturated hydrocarbons: CₙH₂ₙ₊₂ (for example, CH₄ and C₂H₆).' },
  { subject: 'Chemistry', topic: 'Redox reactions', difficulty: 2, stem: 'In a redox reaction, oxidation is the', options: ['gain of electrons', 'loss of electrons', 'gain of hydrogen', 'loss of oxygen'], answer: 1, explanation: 'OIL RIG: Oxidation Is Loss, Reduction Is Gain (of electrons).' },
  { subject: 'Chemistry', topic: 'Gas laws', difficulty: 3, stem: 'At constant temperature, a gas occupies 4 dm³ at 1 atm. What is its volume at 2 atm?', options: ['1 dm³', '2 dm³', '4 dm³', '8 dm³'], answer: 1, explanation: "Boyle's law: P₁V₁ = P₂V₂, so V₂ = (1 × 4) ÷ 2 = 2 dm³." },
  { subject: 'Chemistry', topic: 'Chemical kinetics', difficulty: 2, stem: 'A catalyst speeds up a reaction by', options: ['raising the temperature', 'lowering the activation energy', 'adding more reactants', 'changing the products'], answer: 1, explanation: 'A catalyst gives the reaction a path with lower activation energy and is not used up.' },

  /* ---------- Biology ---------- */
  { subject: 'Biology', topic: 'Cell biology', difficulty: 1, oftenTested: true, stem: 'In which part of a cell does most aerobic respiration take place?', options: ['Ribosome', 'Mitochondrion', 'Golgi body', 'Nucleus'], answer: 1, explanation: 'The mitochondrion releases energy from food by aerobic respiration.' },
  { subject: 'Biology', topic: 'Genetics and variation', difficulty: 2, oftenTested: true, stem: 'A trait that shows a smooth range of values, such as height, is an example of', options: ['discontinuous variation', 'continuous variation', 'a dominant gene', 'a mutation'], answer: 1, explanation: 'Traits with a range between two extremes show continuous variation. Blood group is discontinuous.' },
  { subject: 'Biology', topic: 'Plant nutrition', difficulty: 1, oftenTested: true, stem: 'Which gas do green plants take in for photosynthesis?', options: ['Oxygen', 'Nitrogen', 'Carbon dioxide', 'Hydrogen'], answer: 2, explanation: 'Plants use carbon dioxide and water, with light energy, to make glucose and oxygen.' },
  { subject: 'Biology', topic: 'Genetics and variation', difficulty: 3, stem: 'Two plants that both carry Tt (T tall, dominant) are crossed. What fraction of the offspring is expected to be short?', options: ['0', '1/4', '1/2', '3/4'], answer: 1, explanation: 'Tt × Tt gives TT, Tt, Tt and tt. Only tt (1 in 4) is short.' },
  { subject: 'Biology', topic: 'Ecology', difficulty: 1, stem: 'In a food chain, green plants are', options: ['consumers', 'producers', 'decomposers', 'predators'], answer: 1, explanation: 'Plants make their own food by photosynthesis, so they are producers.' },
  { subject: 'Biology', topic: 'Human physiology', difficulty: 2, oftenTested: true, stem: 'Which blood vessels carry blood away from the heart?', options: ['Veins', 'Arteries', 'Capillaries', 'Lymph vessels'], answer: 1, explanation: 'Arteries carry blood away from the heart; veins bring it back.' },
  { subject: 'Biology', topic: 'Human physiology', difficulty: 2, stem: 'Digestion of protein begins in the', options: ['mouth', 'stomach', 'large intestine', 'gall bladder'], answer: 1, explanation: 'Pepsin in the stomach starts breaking proteins down.' },
  { subject: 'Biology', topic: 'Classification', difficulty: 1, stem: 'Which group of organisms has cells with no true nucleus?', options: ['Fungi', 'Bacteria', 'Protists', 'Plants'], answer: 1, explanation: 'Bacteria are prokaryotes: their DNA is not inside a nucleus.' },
  { subject: 'Biology', topic: 'Reproduction', difficulty: 2, stem: 'Pollination is the transfer of pollen from the', options: ['stigma to the anther', 'anther to the stigma', 'ovary to the style', 'petal to the sepal'], answer: 1, explanation: 'Pollen moves from the anther (male part) to the stigma (female part).' },
  { subject: 'Biology', topic: 'Ecology', difficulty: 3, stem: 'Nitrogen-fixing bacteria in the root nodules of beans change', options: ['nitrates into nitrogen gas', 'nitrogen gas into compounds plants can use', 'ammonia into proteins', 'nitrites into nitrogen gas'], answer: 1, explanation: 'They turn nitrogen from the air into ammonium compounds that the plant can use.' },
];
