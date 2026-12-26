import 'dart:async';
import 'dart:convert';

import 'package:aligntraits/config.dart';
import 'package:aligntraits/core/api.dart';
import 'package:aligntraits/core/autosave.dart';
import 'package:aligntraits/core/format.dart';
import 'package:aligntraits/core/password.dart';
import 'package:aligntraits/core/play.dart';
import 'package:aligntraits/core/google_sign_in.dart';
import 'package:aligntraits/core/push.dart';
import 'package:aligntraits/core/session.dart';
import 'package:aligntraits/core/updates.dart';
import 'package:aligntraits/data/community.dart';
import 'package:aligntraits/data/courses.dart';
import 'package:aligntraits/data/events.dart';
import 'package:aligntraits/data/notifications.dart';
import 'package:aligntraits/data/plans.dart';
import 'package:aligntraits/data/practice.dart';
import 'package:aligntraits/data/report.dart';
import 'package:aligntraits/data/results.dart';
import 'package:aligntraits/data/scholarships.dart';
import 'package:aligntraits/data/settings.dart';
import 'package:aligntraits/screens/home/home_data.dart';
import 'package:aligntraits/screens/schools/easy_apply.dart';
import 'package:aligntraits/screens/workshop/practice_store.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

class MemoryStore implements TokenStore {
  MemoryStore([this.value]);
  String? value;
  @override
  Future<String?> read() async => value;
  @override
  Future<void> write(String token) async => value = token;
  @override
  Future<void> clear() async => value = null;
}

http.Response reply(Object body, [int status = 200]) => http.Response.bytes(utf8.encode(jsonEncode(body)), status, headers: {'content-type': 'application/json'});

Map<String, dynamic> home({String? current, bool checked = false}) => {
      'firstname': 'Tomiwa',
      'utmeScore': 268,
      'steps': [
        for (final k in ['survey', 'careers', 'results', 'matches', 'apply', 'offer']) {'key': k, 'label': k, 'done': false, 'current': k == current, 'to': '/'},
      ],
      'stepsDone': 0,
      'shortlist': [
        {'tier': 'reach', 'label': 'Reach', 'item': {'courseId': '1', 'course': 'Computer Science', 'school': 'University of Lagos'}},
        {'tier': 'realistic', 'label': 'Realistic match', 'item': null},
      ],
      'matchesChecked': checked,
      'top': [
        {'courseId': '1', 'course': 'Computer Science', 'school': 'University of Lagos', 'schoolType': 'FEDERAL_UNIVERSITY', 'place': 'Lagos', 'eligible': true, 'tier': 'reach', 'tierLabel': 'Reach', 'reason': 'x', 'cutOff': 280, 'margin': -12, 'yearOneCost': 142000, 'currency': 'NGN', 'saved': true},
        {'tier': 'safety', 'tierLabel': 'Safety net', 'empty': true},
      ],
      'applications': <dynamic>[],
      'events': <dynamic>[],
      'school': null,
    };

/// A phone's alerts, without Firebase.
class PretendPush implements PushSource {
  PretendPush({this.agrees = true, this.works = true});

  /// What the student answers to the phone's own question.
  bool agrees, works, says = false;
  int forgotten = 0;
  Json? first;
  final _ids = StreamController<String>.broadcast(), _arrived = StreamController<Json>.broadcast(), _tapped = StreamController<Json>.broadcast();

  void arrive(Json d) => _arrived.add(d);
  void tap(Json d) => _tapped.add(d);

  @override
  Future<bool> ready() async => works;
  @override
  Future<bool> allowed() async => says;
  @override
  Future<bool> ask() async => says = agrees;
  @override
  Stream<String> get ids => _ids.stream;
  @override
  Future<void> register() async => _ids.add('phone-1');
  @override
  Future<void> forget() async => forgotten++;
  @override
  Stream<Json> get arrived => _arrived.stream;
  @override
  Stream<Json> get tapped => _tapped.stream;
  @override
  Future<Json?> openedWith() async => first;
}

/// Google Play, without Google.
class PretendPlay implements PlayStore {
  final _buys = StreamController<List<PlayBuy>>.broadcast();
  final bought = <(String, String)>[];
  List<PlayBuy> waiting = [];

  void say(String product, String token, BuyState state) => _buys.add([(product: product, token: token, state: state)]);

  @override
  Stream<List<PlayBuy>> get buys => _buys.stream;
  @override
  Future<Map<String, PlayPrice>> prices(Set<String> products) async => {
        'full_year': (text: '₦10,500.00', amount: 10500, currency: 'NGN'),
        'three_months': (text: '₦3,700.00', amount: 3700, currency: 'NGN'),
      };
  @override
  Future<bool> buy(String product, String account) async {
    bought.add((product, account));
    return true;
  }

  @override
  Future<List<PlayBuy>> unfinished() async => waiting;
}

void main() {
  test('naira', () {
    expect(naira(142000), '₦142,000');
    expect(naira(9900), '₦9,900');
    expect(naira(null), 'Fees not listed yet');
    expect(naira(0), 'Fees not listed yet');
  });

  test('dates are in Lagos time', () {
    expect(longToday(DateTime.utc(2026, 12, 23, 23, 30)), 'Thursday, 24 December');
    expect(greeting(DateTime.utc(2026, 12, 24, 10, 59)), 'Good morning');
    expect(greeting(DateTime.utc(2026, 12, 24, 11)), 'Good afternoon');
    expect(greeting(DateTime.utc(2026, 12, 24, 16)), 'Good evening');
  });

  test('password rules match the web app', () {
    expect(PasswordRules('Short1!').ok, false);
    expect(PasswordRules('longenough').ok, false);
    expect(PasswordRules('Longenough1').ok, true);
    expect(PasswordRules('longenough1!').ok, true);
  });

  group('api', () {
    test('shows the useful message, not the title', () {
      final e = Api.readError(401, {'message': 'Login failed', 'errors': [{'message': 'Wrong email or password.'}]});
      expect(e.message, 'Wrong email or password.');
    });

    test('only clear answers sign a student out', () {
      expect(ApiError('x', status: 401).signedOut, true);
      expect(ApiError('Invalid token', status: 400).signedOut, true);
      expect(ApiError('User not found', status: 404).signedOut, true);
      expect(ApiError('x', status: 500).signedOut, false);
      expect(ApiError('x').signedOut, false);
      expect(ApiError('Course not found', status: 404).signedOut, false);
    });

    test('no connection becomes one plain sentence', () async {
      final api = Api(client: MockClient((_) async => throw http.ClientException('down')), baseUrl: 'https://t.test');
      await expectLater(api.get('/x'), throwsA(isA<ApiError>().having((e) => e.offline, 'offline', true)));
    });

    test('a page of HTML from a broken server is not shown to the student', () async {
      final api = Api(client: MockClient((_) async => http.Response('<html>502</html>', 502)), baseUrl: 'https://t.test');
      await expectLater(api.get('/x'), throwsA(isA<ApiError>().having((e) => e.message, 'message', 'Something went wrong. Please try again.')));
    });
  });

  group('session', () {
    setUp(() => SharedPreferences.setMockInitialValues({'installed': true}));

    test('first open shows the intro', () async {
      final s = Session(api: Api(client: MockClient((_) async => reply({})), baseUrl: 'https://t.test'), store: MemoryStore());
      expect(await s.restore(), Stage.intro);
    });

    test('a new install forgets an old sign in', () async {
      SharedPreferences.setMockInitialValues({});
      final store = MemoryStore('old');
      final s = Session(api: Api(client: MockClient((_) async => reply({})), baseUrl: 'https://t.test'), store: store);
      expect(await s.restore(), Stage.intro);
      expect(store.value, null);
    });

    test('sends the token, and asks for details when they are missing', () async {
      String? sent;
      final api = Api(
        client: MockClient((r) async {
          sent = r.headers['Authorization'];
          return reply({'ok': true, 'data': {'id': '1', 'firstname': '', 'lastname': '', 'email': 'a@b.co', 'role': 'USER'}});
        }),
        baseUrl: 'https://t.test',
      );
      final s = Session(api: api, store: MemoryStore('abc'));
      expect(await s.restore(), Stage.details);
      expect(sent, 'Bearer abc');
    });

    test('a server problem keeps the student signed in', () async {
      final store = MemoryStore('abc');
      final s = Session(api: Api(client: MockClient((_) async => reply({'message': 'oops'}, 500)), baseUrl: 'https://t.test'), store: store);
      expect(await s.restore(), Stage.unreachable);
      expect(store.value, 'abc');
    });

    test('an ended sign in goes to the sign in page', () async {
      final store = MemoryStore('abc');
      final s = Session(api: Api(client: MockClient((_) async => reply({'message': 'No token'}, 401)), baseUrl: 'https://t.test'), store: store);
      expect(await s.restore(), Stage.signedOut);
      expect(store.value, null);
    });
  });

  group('home', () {
    test('reads the server answer', () {
      final d = HomeData(home(current: 'survey'));
      expect(d.savedTiers, 1);
      expect(d.top.first.place, 'Federal university · Lagos');
      expect(d.top.first.fill, closeTo(.4, .001));
      expect(d.top.last.empty, true);
    });

    test('next step follows the path', () {
      expect(nextStep(HomeData(home(current: 'survey'))).title, 'Take the career survey.');
      expect(nextStep(HomeData(home(current: 'matches'))).title, 'Check your eligibility.');
      expect(nextStep(HomeData(home(current: 'matches', checked: true))).text, contains('1 admission tiers'));
      expect(nextStep(HomeData(home())).title, 'You have an offer.');
      expect(nextStep(HomeData(home(current: 'matches'))).go, Go.schools);
      expect(nextStep(HomeData(home(current: 'matches', checked: true))).go, Go.matches);
    });

    test('offers only courses that are not tracked yet', () {
      expect(HomeData(home()).notTracked, {'1': 'Computer Science, University of Lagos'});
      final tracked = home()..['applications'] = [{'id': 'a', 'courseId': '1', 'course': 'x', 'school': 'y', 'status': 'planning', 'statusLabel': 'Planning', 'tier': null, 'tierLabel': null}];
      expect(HomeData(tracked).notTracked, isEmpty);
    });
  });

  test('a returning student opens on Home without waiting, and an ended sign in still shows', () async {
    SharedPreferences.setMockInitialValues({'installed': true, 'details_done': true});
    final api = Api(client: MockClient((_) async => reply({'message': 'No token'}, 401)), baseUrl: 'https://t.test');
    final s = Session(api: api, store: MemoryStore('abc'));
    expect(await s.hasSignIn(), true);
    expect(await s.restore(), Stage.home);
    await pumpEventQueue();
    expect(s.stage, Stage.signedOut);
  });

  group('results', () {
    List<SubjectGrade> jamb(List<String> scores) => [for (final (i, s) in ['English', 'Mathematics', 'Physics', 'Chemistry'].indexed) SubjectGrade(s, scores[i])];

    test('jamb total and rules', () {
      expect(jambTotal(jamb(['66', '72', '68', '62'])), 268);
      expect(jambTotal(jamb(['66', '', '68', '62'])), null);
      expect(jambProblem(jamb(['66', '72', '68', '62'])), null);
      expect(jambProblem(jamb(['66', '172', '68', '62'])), contains('0 to 100'));
      expect(jambProblem([SubjectGrade('English', '50'), SubjectGrade('Physics', '50'), SubjectGrade('Physics', '50'), SubjectGrade('Chemistry', '50')]), contains('only appear once'));
    });

    test("o'level rules", () {
      final names = ['English', 'Mathematics', 'Physics', 'Chemistry', 'Biology'];
      expect(olevelProblem([Exam('WAEC', [for (final n in names) SubjectGrade(n, 'B3')])]), null);
      expect(olevelProblem([Exam('WAEC', [for (final n in names.take(4)) SubjectGrade(n, 'B3')])]), contains('at least 5'));
      expect(olevelProblem([Exam('WAEC', [for (final n in names) SubjectGrade(n, n == 'Physics' ? '' : 'B3')])]), contains('a grade'));
    });

    test('the record goes out and comes back the same, and unused slots are cleared', () {
      final record = recordFromExams([Exam('JAMB', jamb(['66', '72', '68', '62']))]);
      expect(record['ExamType1SubGrades'], ['66', '72', '68', '62']);
      expect(record['ExamType2'], '');
      expect(record['ExamType2Subjects'], null);
      final back = examsFromRecord(record);
      expect(back.single.isJamb, true);
      expect(back.single.rows.last.subject, 'Chemistry');
    });

    test('predicted score matches the web app sums', () {
      final rows = [TermRow('English', '71', '74'), TermRow('Mathematics', '78', '81'), TermRow('Physics', '68', '70'), TermRow('Chemistry', '63', '66'), TermRow('Further Mathematics', '69', '72')];
      expect(rows.first.average, 72.5);
      expect(waecGrade(72.5), 'B2');
      final p = previewUtme(rows, 'IT')!;
      // 72.5, 79.5, 69 and 64.5 at 85 percent: 62 + 68 + 59 + 55 = 244
      expect(p.subjects, ['English', 'Mathematics', 'Physics', 'Chemistry']);
      expect((p.low, p.high), (229, 259));
      expect(previewUtme([TermRow('English')], 'IT'), null);
    });
  });

  group('courses', () {
    test('explore filters become the right address', () {
      const f = ExploreFilters(field: 'Health & Medical', types: {'federal', 'state'}, maxCost: 250000, partner: true);
      expect(f.count, 4);
      expect(f.path(q: 'nursing', sort: 'chance', page: 2), '/career/explore?q=nursing&field=Health+%26+Medical&type=federal%2Cstate&maxCost=250000&partner=true&sort=chance&page=2');
      expect(f.copy(maxCost: () => null).maxCost, null);
      expect(f.copy(state: 'Ogun').maxCost, 250000);
    });

    test('locked matches say what was found, never a price or a promise', () {
      final m = CourseMatches({'careerLabel': 'Nurse', 'locked': true, 'counts': {'top': 3, 'others': 1}, 'top': <dynamic>[], 'others': <dynamic>[]});
      expect(m.foundLine, 'We found 3 top matches and 1 more course for Nurse');
    });

    test('course page reads an empty answer without failing', () {
      final p = CoursePageData({});
      expect(p.ready, false);
      expect(p.saveLabel, 'Save to Your applications');
      expect(p.olevelTitle, '');
      expect(p.scale, null);
    });

    test('exam names are joined in plain words', () {
      final p = CoursePageData({'requirements': {'olevel': [for (final t in ['WAEC', 'NECO', 'GCE']) {'examType': t, 'subjects': <dynamic>[]}]}});
      expect(p.olevelTitle, 'WAEC, NECO or GCE');
    });
  });

  test('tied strongest traits are all named', () {
    final r = CareerReport({
      'ranked': [{'key': 'calm', 'name': 'Calm under pressure', 'score': 80}, {'key': 'curiosity', 'name': 'Curiosity', 'score': 80}],
      'strongest': ['calm', 'curiosity'],
    });
    expect(r.strongestNames, ['Calm under pressure', 'Curiosity']);
  });

  test('easy apply shows exactly what is shared', () {
    final lines = shareLines({
      'name': 'Tomiwa Adebayo', 'phone': '', 'email': 'a@b.co', 'state': 'Ogun',
      'jamb': {'total': 268, 'subjects': [{'subject': 'English', 'score': 66}]},
      'olevel': {'status': 'Out', 'examBody': 'WAEC', 'year': 2026, 'grades': [{'subject': 'Biology', 'grade': 'B3'}]},
    });
    expect(lines.first.$3, 'Tomiwa Adebayo · no phone number yet · a@b.co · Ogun');
    expect(lines[1].$3, 'JAMB 268: English 66. WAEC 2026: Biology B3');
    expect(lines.length, 2);
  });

  group('scholarships', () {
    const law = CourseForScholarships(title: 'Law', level: 'LL.B', university: 'University of Lagos', categoryId: 8, schoolType: 'Federal university');

    test('match by category, title words, school and level', () {
      expect(scholarshipFits({'targets': 'ALL'}, law), true);
      expect(scholarshipFits({'targets': [{'category': 'Law and Legal Studies'}]}, law), true);
      expect(scholarshipFits({'targets': [{'category': 'Engineering', 'titleIncludes': ['engineer']}]}, law), false);
      expect(scholarshipFits({'targets': 'ALL', 'universityIncludes': ['ibadan']}, law), false);
      expect(scholarshipFits({'targets': 'ALL', 'schoolTypes': ['PRIVATE_UNIVERSITY']}, law), false);
      expect(scholarshipFits({'targets': 'ALL'}, const CourseForScholarships(title: 'Law', level: 'Masters', university: 'x')), false);
    });

    test('status follows the dates', () {
      final now = DateTime(2026, 12, 24);
      expect(scholarshipStatus({'opens': '2026-12-01', 'closes': '2026-12-30'}, now).label, 'Closing soon');
      expect(scholarshipStatus({'opens': '2026-12-01', 'closes': '2027-02-28'}, now).label, 'Open now');
      expect(scholarshipStatus({'opens': '2027-01-20'}, now).label, 'Opens soon');
      expect(scholarshipStatus({'closes': '2026-06-30'}, now).label, 'Not open now');
      expect(scholarshipStatus({'standing': true}, now).label, 'Available');
    });
  });

  group('practice exams', () {
    final o = ExamOptions({
      'maxSubjects': 4,
      'secondsPerQuestion': 40,
      'subjects': [
        {'subject': 'Biology', 'questions': 0, 'unseen': 0},
        {'subject': 'Physics', 'questions': 250, 'unseen': 20},
        {'subject': 'English', 'questions': 250, 'unseen': 250},
        {'subject': 'Mathematics', 'questions': 250, 'unseen': 250},
      ],
      'modes': [
        {'value': 'practice', 'perSubject': 50, 'english': 50},
        {'value': 'weak', 'perSubject': 15, 'english': 15},
        {'value': 'exam', 'perSubject': 40, 'english': 60},
      ],
      'weak': {
        'Physics': [
          {'topic': 'Waves', 'section': 'Waves', 'level': 'topic', 'correct': 2, 'total': 5},
          {'topic': 'Heat', 'section': 'Heat', 'level': 'topic', 'correct': 0, 'total': 3},
        ],
      },
    });

    test('Mathematics and Use of English come first, coming soon last', () {
      expect([for (final x in o.subjects) x.key], ['Mathematics', 'English', 'Physics', 'Biology']);
      expect(o.countLine(ExamMode.exam), '40 questions a subject, 60 for Use of English');
    });

    test('works out the paper before it starts', () {
      final p = o.plan(ExamMode.exam, ['English', 'Mathematics']);
      expect(p.total, 100);
      expect(p.minutes, 67);
      expect(p.allNew, true);
      expect(o.plan(ExamMode.practice, ['Physics']).allNew, false);
    });

    test('weak topics: weakest first, and subjects without any sit out', () {
      expect([for (final t in o.weakIn(['Physics', 'English'])) t.topic], ['Heat', 'Waves']);
      expect(o.plan(ExamMode.weak, ['Physics', 'English']).subjects, ['Physics']);
    });

    test('times', () {
      expect(clockTime(7101), '1:58:21');
      expect(clockTime(980), '16:20');
      expect(aboutTime(133), 'About 2 hours 13 minutes');
      expect(usedTime(6720), '1 h 52 min');
    });

    test('the 400 scale is only for a full Exam of four subjects', () {
      Attempt a(String mode, List<String> subjects) => Attempt({'mode': mode, 'subjects': subjects, 'status': 'finished'});
      expect(a('exam', ['A', 'B', 'C', 'D']).outOf400, true);
      expect(a('practice', ['A', 'B', 'C', 'D']).outOf400, false);
      expect(a('exam', ['A', 'B']).outOf400, false);
    });

    test('a paper can be continued until its time is over', () async {
      SharedPreferences.setMockInitialValues({});
      final now = DateTime.now();
      await PracticeStore.opened('s1', Attempt({'id': 'a1', 'endsAt': now.add(const Duration(minutes: 5)).toUtc().toIso8601String()}));
      await PracticeStore.keep('a1', {'q1': 2});
      expect(await PracticeStore.openPaper('s1', now), 'a1');
      expect(await PracticeStore.openPaper('s1', now.add(const Duration(minutes: 6))), null);
      expect(await PracticeStore.openPaper('someone else', now), null);
      expect(await PracticeStore.kept('a1'), {'q1': 2});
      await PracticeStore.finished('s1', 'a1');
      expect(await PracticeStore.openPaper('s1', now), null);
    });
  });

  group('events', () {
    CommunityEvent e(String kind, String starts, {String? ends, bool reminded = false}) =>
        CommunityEvent({'id': '1', 'title': 'x', 'kind': kind, 'format': 'ONLINE', 'status': 'SCHEDULED', 'startsAt': starts, 'endsAt': ends, 'reminded': reminded});
    final now = DateTime.utc(2026, 12, 24, 12);

    test('deadline', () {
      final d = e('DEADLINE', '2026-12-31T22:59:00.000Z', reminded: true);
      expect(d.when, 'Closes 11:59 p.m.');
      expect(d.line(now), '7 days left. Reminder set');
      expect(d.phase(DateTime.utc(2026, 12, 31, 10)), Phase.today);
      expect(d.phase(DateTime.utc(2026, 12, 31, 23)), Phase.ended);
    });

    test('exam window', () {
      final x = e('EXAM', '2027-03-15T07:30:00.000Z', ends: '2027-03-25T17:00:00.000Z');
      expect(x.when, '15 to 25 March');
      expect(x.googleCalendar, contains('20270315%2F20270326'));
    });

    test('a live session opens ten minutes early', () {
      final s = e('LIVE_SESSION', '2026-12-24T15:00:00.000Z', ends: '2026-12-24T16:00:00.000Z');
      expect(s.when, '4:00 p.m. to 5:00 p.m.');
      expect(s.phase(DateTime.utc(2026, 12, 24, 14, 49)), Phase.today);
      expect(s.phase(DateTime.utc(2026, 12, 24, 14, 50)), Phase.now);
      expect(s.phase(DateTime.utc(2026, 12, 24, 16, 1)), Phase.ended);
    });
  });

  group('messages', () {
    final ada = Person({'name': 'Ada O.', 'initials': 'AO'}), me = Person({'name': 'Tomiwa A.', 'initials': 'TA'});
    Message m(String id, {bool mine = false, int minute = 0}) => Message(id: id, body: id, at: '2026-12-24T08:${minute.toString().padLeft(2, '0')}:00.000Z', mine: mine, by: mine ? me : ada);

    test('the New messages line sits above the first unread one', () {
      final list = [m('a'), m('b'), m('c', mine: true), m('d')];
      expect(firstUnread(list, 2), 'b');
      expect(firstUnread(list, 0), null);
      expect(firstUnread(list, 9), 'a');
    });

    test('adds only what is new, and groups what was sent together', () {
      expect([for (final x in addNew([m('a')], [m('a'), m('b')])) x.id], ['a', 'b']);
      expect(sameGroup(m('a'), m('b', minute: 4)), true);
      expect(sameGroup(m('a'), m('b', minute: 6)), false);
      expect(sameGroup(m('a'), m('b', mine: true)), false);
    });

    test('bold, italic, lists and links', () {
      final p = readMessage('**Note** see _this_ at jamb.gov.ng.\n- one');
      expect(p.first, (text: 'Note', bold: true, italic: false, link: null));
      expect(p.where((x) => x.italic).single.text, 'this');
      expect(p.where((x) => x.link != null).single.link, 'https://jamb.gov.ng');
      expect(p.last.text, '.\n• one');
    });
  });

  group('profile and settings', () {
    test('a wrong current password never signs the student out', () async {
      final store = MemoryStore('abc');
      final api = Api(client: MockClient((_) async => reply({'ok': false, 'message': 'Invalid credentials', 'errors': [{'message': 'Current password is incorrect'}]}, 401)), baseUrl: 'https://t.test')..token = 'abc';
      Session(api: api, store: store);
      await expectLater(api.patch('/users/password', {}), throwsA(isA<ApiError>()));
      expect(store.value, 'abc');
    });

    test('school codes drop spaces, dashes and letters that are never used', () {
      expect(cleanCode('k7q-2px'), 'K7Q2PX');
      expect(cleanCode('0O1IL K7'), 'K7');
      expect(cleanCode('ABCDEFGH'), 'ABCDEF');
    });

    test('phone numbers show without the country code', () {
      expect(localPhone('+2348035550142'), '803 555 0142');
      expect(localPhone('08035550142'), '803 555 0142');
      expect(localPhone('+447911123456'), '+447911123456');
    });

    test("JAMB's age rule", () {
      expect(under16ForJamb(DateTime(2010, 9, 30)), false);
      expect(under16ForJamb(DateTime(2010, 10, 1)), true);
    });

    test('a plan can be bought again only in its last 14 days', () {
      final now = DateTime.utc(2026, 12, 24, 12);
      Student s(String plan, int days) => Student(id: '1', firstname: 'A', lastname: 'B', email: 'a@b.co', plan: plan, planEnds: now.add(Duration(days: days)));
      expect(planDaysLeft(s('YEARLY', 15), now), 15);
      expect(canExtend(s('YEARLY', 15), now), false);
      expect(canExtend(s('YEARLY', 14), now), true);
      expect(canExtend(s('SCHOOL_PARTNER', 3), now), false);
      expect(planDaysLeft(s('YEARLY', -1), now), null);
    });

    test('changes made during a save are sent after it', () async {
      var page = 'a';
      final sent = <String>[];
      final save = Autosave(() async {
        sent.add(page);
        await Future<void>.delayed(const Duration(milliseconds: 10));
      }, wait: const Duration(milliseconds: 1));
      final first = save.run();
      page = 'b';
      save.changed();
      await first;
      expect(await save.finish(), true);
      expect(sent, ['a', 'b']);
      expect(save.state, SaveState.saved);
      save.dispose();
    });
  });

  test('updates: the Google Play version and a build made by hand are never sent to the website', () async {
    SharedPreferences.setMockInitialValues({});
    final asked = <String>[];
    final api = Api(
      baseUrl: 'https://t.test',
      client: MockClient((r) async {
        asked.add('${r.url}');
        return reply({'ok': true, 'data': {'offered': true, 'versionName': '2.0.0', 'build': 200, 'minBuild': 200}});
      }),
    );
    expect(await Updates(build: 0).check(api), null);
    expect(asked, isEmpty);
    expect(await Updates(build: 101, fromPlay: true).check(api), null);
    expect(asked, hasLength(1)); // still counted as someone who has the app
    expect((await Updates(build: 101).check(api))!.must, true);
    expect(await Updates(build: 200).check(api), null);
  });

  test('Google sign in: only the fingerprint of the secret is sent (the example from RFC 7636)', () {
    expect(GoogleSignIn.fingerprint('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  group('Google Play', () {
    setUp(() => AppConfig.payOnWeb = false);
    tearDown(() => AppConfig.payOnWeb = true);
    PlayPay pay(PretendPlay shop) => PlayPay()..store = shop;
    Session session(List<String> tokens, {bool ready = true, String state = 'paid'}) => Session(
          api: Api(
            client: MockClient((r) async {
              if (r.url.path.endsWith('/google')) return reply({'ok': true, 'data': {'ready': ready, 'account': ready ? 'tag' : null, 'products': ready ? {'YEARLY': 'full_year'} : <String, String>{}}});
              if (r.url.path.endsWith('/confirm')) {
                tokens.add('${(jsonDecode(r.body) as Map)['purchaseToken']}');
                return reply({'ok': true, 'data': {'state': state}});
              }
              return reply({'ok': true, 'data': {'id': '1', 'firstname': 'A', 'lastname': 'B', 'email': 'a@b.co'}});
            }),
            baseUrl: 'https://t.test',
          )..token = 'abc',
          store: MemoryStore('abc'),
        );

    test('nothing is sold until the server is ready', () async {
      final p = pay(PretendPlay());
      await p.start(session([], ready: false));
      expect(p.selling, false);
      expect(p.priceOf('YEARLY'), null);
    });

    test('a plan that was paid for while the app was closed is given on the next start', () async {
      final tokens = <String>[], shop = PretendPlay()..waiting = [(product: 'full_year', token: 'old', state: BuyState.bought)];
      final p = pay(shop), said = <PlayEnd>[];
      p.results.listen((r) => said.add(r.end));
      await p.start(session(tokens));
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(p.selling, true);
      expect(tokens, ['old']);
      expect(said, [PlayEnd.paid]);
      p.stop();
      expect(p.selling, false);
    });

    test('a waiting payment is told once someone is paying, and stays quiet otherwise', () async {
      final tokens = <String>[], shop = PretendPlay(), said = <PlayEnd>[];
      final p = pay(shop);
      p.results.listen((r) => said.add(r.end));
      await p.start(session(tokens, state: 'waiting'));
      shop.waiting = [(product: 'full_year', token: 'slow', state: BuyState.waiting)];
      expect(await p.recover(), false);
      await p.buy('YEARLY');
      expect(p.busy, true);
      shop.say('full_year', 'slow', BuyState.waiting);
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(p.busy, false);
      expect(said, [PlayEnd.waiting]);
      p.stop();
    });
  });

  test('the bell groups by day in Lagos, and says when in few words', () {
    final now = DateTime.utc(2026, 12, 24, 9); // Thursday, 10 a.m. in Lagos
    expect(noticeSection(DateTime.utc(2026, 12, 23, 23, 30), now), 'Today'); // 12:30 a.m. in Lagos
    expect(noticeTime(DateTime.utc(2026, 12, 24, 7, 12), now), '8:12 a.m.');
    expect(noticeTime(DateTime.utc(2026, 12, 23, 17), now), 'Yesterday, 6:00 p.m.');
    expect(noticeTime(DateTime.utc(2026, 12, 22, 9), now), 'Tuesday');
    expect(noticeSection(DateTime.utc(2026, 12, 18, 9), now), 'This week');
    expect(noticeSection(DateTime.utc(2026, 12, 17, 9), now), 'Earlier');
    expect(noticeTime(DateTime.utc(2026, 12, 17, 9), now), '17 December');
  });

  test('a notification with nothing filled in never breaks the list', () {
    final p = NoticePage(const {'items': [<String, dynamic>{}], 'groups': null});
    expect(p.items.single.to, '');
    expect(p.keptDays, 60);
    expect(CourseChange(const {}).compared, false);
  });

  test('times of day in minutes read as on a clock', () {
    expect([minuteClock(0), minuteClock(420), minuteClock(720), minuteClock(1260), minuteClock(1439)], ['12:00 a.m.', '7:00 a.m.', '12:00 p.m.', '9:00 p.m.', '11:59 p.m.']);
  });

  test('an alert from the phone is text only, and a broken link opens nothing', () {
    final n = Notice.alert(const {'to': 'notice', 'id': 'n1', 'kind': 'course-change', 'group': 'courses', 'title': 'A saved course has a new cut-off', 'link': '{"to":"course-change","courseId":"c1","since":"x"}'});
    expect([n.to, n.link['courseId'], n.icon], ['course-change', 'c1', 'cap']);
    expect(Notice.alert(const {'link': '{broken'}).to, '');
    expect(Notice.alert(const {}).to, '');
  });

  group('phone alerts', () {
    late List<String> sent;
    Session session(String id) {
      sent = [];
      return Session(
        api: Api(
          client: MockClient((r) async {
            sent.add('${r.method} ${r.url.path}');
            return reply({'ok': true, 'data': {'id': id, 'firstname': 'A', 'lastname': 'B', 'email': 'a@b.co', 'gender': 'MALE'}});
          }),
          baseUrl: 'https://t.test',
        )..token = 'abc',
        store: MemoryStore('abc'),
      );
    }

    test('nothing is registered until the student says yes, and a sign out takes the phone off', () async {
      SharedPreferences.setMockInitialValues({});
      final phone = PretendPush(), p = Push()..source = phone, s = session('1');
      await s.refresh();
      await p.start(s);
      expect([p.available, p.on, await p.shouldAsk()], [true, false, true]);
      expect(sent.where((x) => x.contains('device')), isEmpty);
      expect(await p.ask(), true);
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(sent.last, 'POST /notifications/device');
      expect(await p.shouldAsk(), false);
      await s.signOut();
      expect(sent.last, 'DELETE /notifications/device');
      expect([p.on, phone.forgotten, s.api.token], [false, 1, null]);
    });

    test('Not now is remembered, for that student only', () async {
      SharedPreferences.setMockInitialValues({});
      final p = Push()..source = PretendPush(), one = session('1');
      await one.refresh();
      await p.start(one);
      await p.notNow();
      expect(await p.shouldAsk(), false);
      expect(await p.due(), Ask.nothing);
      // Two weeks later: the pop up.
      await (await SharedPreferences.getInstance()).setInt('push_next_1', DateTime.now().millisecondsSinceEpoch - 1);
      expect(await p.due(), Ask.popUp);
      p.hush(true);
      expect(await p.due(), Ask.nothing); // never during a practice exam or the survey
      p.hush(false);
      await one.signOut();
      final two = session('2');
      await two.refresh();
      await p.start(two);
      expect(await p.shouldAsk(), true);
    });

    test('the phone says no, then the student allows it in the phone settings', () async {
      SharedPreferences.setMockInitialValues({});
      final phone = PretendPush(agrees: false), p = Push()..source = phone, s = session('1');
      await s.refresh();
      await p.start(s);
      expect(await p.ask(), false);
      expect(p.blocked, true); // it refused at once, without asking the student
      phone.says = true;
      await p.check();
      expect(p.on, true);
      phone.says = false;
      await Future<void>.delayed(const Duration(milliseconds: 20));
      await p.check();
      expect([p.on, sent.last], [false, 'DELETE /notifications/device']);
    });

    test('a phone without Google Play services never asks', () async {
      SharedPreferences.setMockInitialValues({});
      final p = Push()..source = PretendPush(works: false), s = session('1');
      await s.refresh();
      await p.start(s);
      expect([p.available, await p.shouldAsk(), await p.ask()], [false, false, false]);
    });
  });
}
