import 'dart:convert';

import 'package:aligntraits/config.dart';
import 'package:aligntraits/core/api.dart';
import 'package:aligntraits/core/google_sign_in.dart';
import 'package:aligntraits/core/play.dart';
import 'package:aligntraits/core/push.dart';
import 'package:aligntraits/core/session.dart';
import 'package:aligntraits/core/updates.dart';
import 'package:aligntraits/core/widgets.dart' show AtIcon, Choice, RoundButton;
import 'package:aligntraits/main.dart';
import 'package:aligntraits/screens/legal.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'logic_test.dart' show MemoryStore, PretendPlay, PretendPush, home, reply;

Future<void> open(WidgetTester tester, {String? token, MockClientHandler? server}) async {
  tester.view.physicalSize = const Size(390 * 3, 844 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final api = Api(client: MockClient(server ?? ((_) async => reply({'ok': true}))), baseUrl: 'https://t.test');
  await tester.pumpWidget(AlignTraitsApp(session: Session(api: api, store: MemoryStore(token))));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 2200));
  await tester.pump(const Duration(milliseconds: 400));
  await tester.pumpAndSettle();
}

Future<http.Response> student(http.Request r) async {
  final path = r.url.path;
  if (path == '/users') return reply({'ok': true, 'data': {'id': '1', 'firstname': 'Tomiwa', 'lastname': 'Adebayo', 'email': 'a@b.co', 'gender': 'FEMALE', 'role': 'USER'}});
  if (path == '/student/home') return reply({'ok': true, 'data': home(current: 'survey')});
  if (path == '/career/report') return reply({'ok': true, 'data': {'report': null, 'hasOldResult': false, 'retakeAt': null, 'student': {'firstname': 'Tomiwa'}}});
  if (path == '/career/explore') {
    return reply({'ok': true, 'data': {
      'total': 1, 'page': 1, 'sort': 'name', 'access': {'subscribed': false, 'results': null}, 'options': {'fields': <String>[], 'states': <String>[]},
      'items': [{'courseId': 'c1', 'title': 'Nursing Science', 'school': {'name': 'Sample University', 'initials': 'SU', 'type': 'Private'}, 'partner': false, 'saved': null, 'chance': {'state': 'locked'}}],
    }});
  }
  if (path == '/career/course-page/c1') {
    return reply({'ok': true, 'data': {
      'course': {'id': 'c1', 'title': 'Nursing Science', 'programLevel': 'B.NSc'}, 'school': {'name': 'Sample University', 'type': 'Private university', 'state': 'Ogun'},
      'chance': {'state': 'locked'}, 'saved': {'tier': null, 'application': null}, 'getReady': {'subjects': <String>[], 'workshops': <String>[]}, 'others': <String>[], 'funding': <String, bool>{},
    }});
  }
  if (path == '/workshops') {
    return reply({'ok': true, 'data': {'categories': ['UTME Prep'], 'previewOnly': true, 'courses': [
      {'slug': 'maths', 'category': 'UTME Prep', 'title': 'Post-UTME Mathematics Intensive', 'summary': 'Six weeks.', 'cover': 'maths', 'weeks': 6, 'sessions': 12, 'level': 'Intermediate', 'preview': true, 'notify': false},
    ]}});
  }
  if (path == '/exams/options') {
    return reply({'ok': true, 'data': {
      'maxSubjects': 4, 'secondsPerQuestion': 40, 'weak': <String, dynamic>{},
      'subjects': [for (final x in ['English', 'Mathematics']) {'subject': x, 'questions': 1, 'unseen': 1}],
      'modes': [for (final x in ['warmup', 'practice', 'weak', 'exam']) {'value': x, 'perSubject': 1, 'english': 1}],
    }});
  }
  if (path == '/exams/attempts') return reply({'ok': true, 'data': {'id': 'a1'}});
  if (path == '/exams/attempts/a1' && r.method == 'GET') return reply({'ok': true, 'data': paper()});
  if (path == '/exams/attempts/a1/finish') {
    return reply({'ok': true, 'data': {
      ...paper(), 'status': 'finished',
      'result': {'correct': 2, 'total': 2, 'practiceScore': 200, 'usedSeconds': 60, 'topicsToWork': <dynamic>[], 'perSection': <dynamic>[], 'perSubject': [for (final x in ['Mathematics', 'English']) {'subject': x, 'correct': 1, 'total': 1, 'score100': 100}]},
    }});
  }
  if (path == '/community/channels') {
    return reply({'ok': true, 'data': {
      'channels': [{'id': '1', 'slug': 'jamb-candidates', 'name': 'jamb-candidates', 'description': 'Exam slips', 'welcome': 'Be kind.', 'joined': true, 'memberCount': 2, 'unread': 1}],
      'me': {'name': 'Tomiwa A.', 'initials': 'TA', 'staff': false, 'role': 'USER', 'rulesAccepted': true, 'postBlock': null},
    }});
  }
  if (path == '/community/channels/jamb-candidates/messages') {
    if (r.method == 'POST') return reply({'ok': true, 'data': {'id': 'm2', 'body': 'Good morning', 'createdAt': '2026-12-24T08:20:00.000Z', 'mine': true, 'author': {'name': 'Tomiwa A.', 'initials': 'TA'}, 'reactions': <dynamic>[]}}, 201);
    final later = r.url.queryParameters.containsKey('after');
    return reply({'ok': true, 'data': {
      'channel': {'slug': 'jamb-candidates', 'name': 'jamb-candidates', 'welcome': 'Be kind.'}, 'joined': true, 'hasMore': false, 'pinned': <dynamic>[], 'removed': <dynamic>[], 'reactions': <String, dynamic>{}, 'serverTime': '2026-12-24T08:30:00.000Z',
      'messages': [if (!later) {'id': 'm1', 'body': 'Is the date out?', 'createdAt': '2026-12-24T08:14:00.000Z', 'mine': false, 'author': {'name': 'Amaka O.', 'initials': 'AO'}, 'reactions': [{'emoji': '👍', 'count': 4, 'mine': false}]}],
    }});
  }
  if (path == '/community/events') {
    return reply({'ok': true, 'data': {'events': [
      {'id': 'e1', 'title': 'Polytechnic deadline', 'kind': 'DEADLINE', 'format': 'ONLINE', 'status': 'SCHEDULED', 'startsAt': DateTime.now().toUtc().add(const Duration(days: 5)).toIso8601String(), 'agenda': ['Check CAPS'], 'reminderCount': 0, 'reminded': false},
    ]}});
  }
  if (path == '/community/events/e1/reminder') return reply({'ok': true, 'data': {'reminded': true, 'reminderCount': 1}});
  if (path == '/news/latest') return reply({'ok': true, 'data': [{'id': 'w1', 'title': 'JAMB opens a new portal', 'source': 'Punch, 24 December', 'url': 'https://example.com', 'summary': 'Short.', 'action': '', 'topic': 'education', 'date': '2026-12-24T08:00:00.000Z'}]});
  return reply({'ok': true, 'data': {'unread': {'total': 3}}});
}

Map<String, dynamic> paper() => {
      'id': 'a1', 'mode': 'practice', 'status': 'running', 'subjects': ['Mathematics', 'English'], 'total': 2,
      'startedAt': DateTime.now().toUtc().toIso8601String(), 'serverNow': DateTime.now().toUtc().toIso8601String(), 'endsAt': DateTime.now().toUtc().add(const Duration(minutes: 20)).toIso8601String(),
      'answers': <String, dynamic>{}, 'flags': <String>[],
      'questions': [
        {'id': 'q1', 'subject': 'Mathematics', 'stem': 'What is 4 + 5?', 'options': ['nine', 'ten'], 'correct': 0, 'chosen': 0},
        {'id': 'q2', 'subject': 'English', 'stem': 'Pick the noun.', 'options': ['run', 'book'], 'correct': 1, 'chosen': 1},
      ],
    };

/// A student with results, a plan and a profile. It remembers what the app sends.
class Account {
  final sent = <http.Request>[];
  bool jamb = true, covered = false, deleting = false, google = false, changed = false;
  int planDays = 100;
  String paystack = 'pending';
  List<Map<String, dynamic>> bell = [];

  Map<String, dynamic> body(String path) => jsonDecode(sent.lastWhere((r) => r.url.path == path && r.method != 'GET').body) as Map<String, dynamic>;

  Future<http.Response> call(http.Request r) async {
    final path = r.url.path;
    if (r.method != 'GET') sent.add(r);
    if (path == '/users') {
      final ends = DateTime.now().toUtc().add(Duration(days: planDays)).toIso8601String();
      return reply({'ok': true, 'data': {
        'id': '1', 'firstname': 'Tomiwa', 'lastname': 'Adebayo', 'email': 'a@b.co', 'gender': 'FEMALE', 'role': 'USER',
        'payment_plan': covered ? 'SCHOOL_PARTNER' : 'YEARLY', 'payment_plan_expires_at': ends, 'schoolAccess': covered ? {'schoolName': 'Sample School', 'expiresAt': ends} : null,
        'transactions': [{'id': 't1', 'reference': 'acc_1', 'paymentPlan': 'YEARLY', 'amount': 9900, 'currency': 'NGN', 'status': 'SUCCESS', 'createdAt': '2026-12-24T08:00:00.000Z'}],
      }});
    }
    if (path == '/ambassadors/me' || path == '/partners/me') return reply({'ok': false, 'message': 'Not found here.'}, 404);
    if (path == '/student/settings/profile') {
      if (jsonDecode(r.body)['phone'] == '12') return reply({'ok': false, 'status': 400, 'message': 'Check the highlighted answers.', 'fields': {'phone': 'Enter a Nigerian phone number.'}}, 400);
      return reply({'ok': true, 'data': <String, dynamic>{}});
    }
    if (path == '/student/settings') {
      return reply({'ok': true, 'data': {
        'profile': {'firstname': 'Tomiwa', 'middleName': '', 'lastname': 'Adebayo', 'dob': '2009-05-14', 'classLevel': 'SS3', 'classArm': 'Science', 'stateOfOrigin': 'Ogun', 'stateLive': 'Lagos', 'phone': '+2348039990142', 'email': 'a@b.co', 'whatsappSame': true},
        'school': null, 'photo': {'url': null, 'inCommunity': false},
        'academics': {'utme': {'year': 2026, 'total': 268}, 'olevel': {'status': 'OUT', 'year': null}, 'directEntry': {'on': false, 'type': ''}},
        'strength': {'percent': 90, 'next': {'label': 'a parent or guardian', 'to': 'profile', 'reaches': 100}},
        'summary': {'state': 'Lagos', 'results': 'Results added'},
        'options': {'classes': ['SS3'], 'arms': ['Science'], 'states': ['Lagos', 'Ogun'], 'relations': ['Mother'], 'directEntryTypes': ['A-Level', 'ND']},
      }});
    }
    if (path.startsWith('/admission-logic/academic-records')) {
      if (r.method == 'PUT') jamb = false;
      return reply({'ok': true, 'data': [
        {'id': 'r1', if (jamb) ...{'ExamCountry1': 'Nigeria', 'ExamType1': 'JAMB', 'ExamType1Subjects': ['English', 'Mathematics', 'Physics', 'Chemistry'], 'ExamType1SubGrades': ['66', '72', '68', '62']}},
      ]});
    }
    if (path.startsWith('/notifications')) return notifications(r);
    if (path == '/career/changes') {
      return reply({'ok': true, 'data': {'count': changed ? 1 : 0, 'courses': [if (changed) {'courseId': 'c1', 'title': 'Nursing Science', 'school': 'Sample University', 'what': ['cut-off'], 'since': '2026-12-24T08:00:00.000Z'}]}});
    }
    if (path == '/career/changes/course/c1') {
      return reply({'ok': true, 'data': {
        'course': {'id': 'c1', 'title': 'Nursing Science'}, 'school': 'Sample University', 'changedAt': '2026-12-24T08:00:00.000Z', 'what': ['cut-off'],
        'chance': {'before': 75, 'now': 67}, 'ask': null, 'items': [{'field': 'cutOff', 'label': 'Cut-off', 'before': '235', 'now': '245'}],
        'lines': ['The cut-off moved up by 10.', 'Your 268 is above the cut-off of 245.', 'This course stays a Realistic match for you.'],
      }});
    }
    if (path == '/career/predicted') return reply({'ok': true, 'data': null});
    if (path == '/monthly/payment/google') {
      return reply({'ok': true, 'data': {'ready': google, 'account': google ? 'tag' : null, 'products': google ? {'YEARLY': 'full_year', 'QUARTERLY': 'three_months'} : <String, String>{}}});
    }
    if (path == '/monthly/payment/paystack/subscription') return reply({'ok': true, 'data': {'authorization_url': 'https://checkout.paystack.com/abc', 'reference': 'acc_9'}});
    if (path == '/monthly/payment/check') return reply({'ok': true, 'data': {'state': paystack}});
    if (path == '/monthly/payment/google/confirm') return reply({'ok': true, 'data': {'state': 'paid'}});
    if (path == '/school-codes/redeem') {
      covered = true;
      return reply({'ok': true, 'data': {'schoolName': 'Sample School'}});
    }
    if (path == '/account/deletion') {
      if (r.method == 'POST') deleting = true;
      if (r.method == 'DELETE') deleting = false;
      return reply({'ok': true, 'message': 'Done.', 'data': {'pending': deleting ? {'when': 'Sunday 27 December at 9:41 a.m.'} : null}});
    }
    return student(r);
  }

  /// The bell, as the server keeps it.
  http.Response notifications(http.Request r) {
    final path = r.url.path;
    if (path == '/notifications/test') return reply({'ok': true, 'message': 'On its way. Close the app now to see it arrive.', 'data': {'seconds': 8}});
    if (path == '/notifications/device') return reply({'ok': true, 'data': {'on': true}});
    if (path == '/notifications/pause') {
      return reply({'ok': true, 'data': {'slug': 'jamb-candidates', 'until': DateTime.now().toUtc().add(const Duration(hours: 8)).toIso8601String()}});
    }
    if (path == '/notifications/settings') {
      return reply({'ok': true, 'data': {'groups': {for (final g in ['dates', 'courses', 'family', 'messages', 'practice']) g: true}, 'posts': true}});
    }
    if (path == '/notifications/read') {
      final b = jsonDecode(r.body) as Map;
      for (final n in bell) {
        if (b['all'] == true || (b['ids'] as List).contains(n['id'])) n['read'] = true;
      }
    } else if (r.method == 'DELETE') {
      bell.removeWhere((n) => path.endsWith('/${n['id']}'));
    }
    final groups = <String, int>{};
    for (final n in bell.where((n) => n['read'] != true)) {
      groups.update('${n['group']}', (v) => v + 1, ifAbsent: () => 1);
    }
    final only = r.url.queryParameters['group'];
    return reply({'ok': true, 'data': {'unread': groups.values.fold(0, (a, b) => a + b), 'groups': groups, 'keptDays': 60, 'more': false, 'items': bell.where((n) => only == null || n['group'] == only).toList()}});
  }
}

/// Two unread lines and one read.
List<Map<String, dynamic>> bellLines() {
  String ago(Duration d) => DateTime.now().toUtc().subtract(d).toIso8601String();
  return [
    {'id': 'n1', 'kind': 'course-change', 'group': 'courses', 'title': 'A saved course has a new cut-off', 'body': 'Nursing Science, Sample University. See what it does to your chance.', 'link': {'to': 'course-change', 'courseId': 'c1', 'since': '2026-12-24T08:00:00.000Z'}, 'at': ago(Duration.zero), 'read': false},
    {'id': 'n2', 'kind': 'posts', 'group': 'messages', 'title': '12 new posts in #jamb-candidates', 'body': 'Amaka O., Ibrahim S. and 5 others', 'link': {'to': 'channel', 'slug': 'jamb-candidates'}, 'at': ago(const Duration(days: 3)), 'read': false},
    {'id': 'n3', 'kind': 'payment', 'group': 'account', 'title': 'Payment received', 'body': 'Full year, ₦9,900. Your receipt is in Plan and billing.', 'link': {'to': 'billing'}, 'at': ago(const Duration(days: 20)), 'read': true},
  ];
}

/// Taps a small box by what a screen reader calls it.
Future<void> tick(WidgetTester tester, String label) async {
  final box = find.byWidgetPredicate((w) => w is Semantics && w.properties.label == label);
  await tester.ensureVisible(box);
  await tester.pumpAndSettle();
  await tester.tap(box);
  await tester.pumpAndSettle();
}

PretendPush usePush({bool agrees = true}) {
  final phone = PretendPush(agrees: agrees);
  push.reset(phone);
  addTearDown(push.reset);
  return phone;
}

Future<Account> openBell(WidgetTester tester, List<Map<String, dynamic>> lines) async {
  SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
  final account = Account()..bell = lines;
  await open(tester, token: 'abc', server: account.call);
  await tester.tap(find.byWidgetPredicate((w) => w is RoundButton && w.icon == 'bell').first);
  await tester.pumpAndSettle();
  return account;
}

Future<Account> openSettings(WidgetTester tester, String row, {bool google = false}) async {
  SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
  final account = Account()..google = google;
  await open(tester, token: 'abc', server: account.call);
  await tester.tap(find.text('TA').first);
  await tester.pumpAndSettle();
  await tester.ensureVisible(find.text(row));
  await tester.pumpAndSettle();
  await tester.tap(find.text(row));
  await tester.pumpAndSettle();
  return account;
}

Future<void> press(WidgetTester tester, String text) async {
  await tester.ensureVisible(find.text(text).first);
  await tester.pumpAndSettle();
  await tester.tap(find.text(text).first);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('first open: animation, three pages, then create account', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true});
    await open(tester);
    expect(find.text('See where you can realistically get in'), findsOneWidget);
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();
    expect(find.text('Make the decision together'), findsOneWidget);
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Create my account'));
    await tester.pumpAndSettle();
    expect(find.text('Create your free account'), findsOneWidget);
  });

  testWidgets('second open goes to sign in, and a wrong password says why', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    await open(tester, server: (_) async => reply({'message': 'Login failed', 'errors': [{'message': 'Wrong email or password.'}]}, 401));
    expect(find.text('Pick up where you left off'), findsOneWidget);
    await tester.enterText(find.byType(TextField).at(0), 'a@b.co');
    await tester.enterText(find.byType(TextField).at(1), 'nope');
    await tester.pump();
    await tester.tap(find.text('Sign in'));
    await tester.pumpAndSettle();
    expect(find.text('Wrong email or password.'), findsOneWidget);
  });

  testWidgets('a signed in student sees Home, the five tabs, and Profile at the top', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    await open(tester, token: 'abc', server: student);
    expect(find.text('Take the career survey.'), findsOneWidget);
    for (final t in ['Home', 'Career path', 'Schools', 'Workshop', 'Community']) {
      expect(find.text(t), findsOneWidget);
    }
    expect(find.text('Profile'), findsNothing);
    await tester.tap(find.text('TA').first);
    await tester.pumpAndSettle();
    expect(find.text('Sign out'), findsOneWidget);
  });

  testWidgets('a returning student sees the rings touch, then Home, in under a second', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true, 'details_done': true});
    tester.view.physicalSize = const Size(390 * 3, 844 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final api = Api(client: MockClient(student), baseUrl: 'https://t.test');
    await tester.pumpWidget(AlignTraitsApp(session: Session(api: api, store: MemoryStore('abc'))));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 10));
    expect(find.text('Schools'), findsNothing);
    await tester.pump(const Duration(milliseconds: 420));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('Schools'), findsOneWidget);
    await tester.pumpAndSettle();
  });

  testWidgets('Career path starts the survey, and an answer moves to the next question', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    await open(tester, token: 'abc', server: student);
    await tester.tap(find.text('Career path'));
    await tester.pumpAndSettle();
    expect(find.text('Find careers and courses that fit who you are'), findsOneWidget);
    await tester.scrollUntilVisible(find.text('Start the survey'), 200, scrollable: find.byType(Scrollable).last);
    await tester.pumpAndSettle(); // redraw after the scroll, or the tap lands where the button used to be
    await tester.tap(find.text('Start the survey'));
    await tester.pumpAndSettle();
    expect(find.text('1 of 15'), findsOneWidget);
    await tester.ensureVisible(find.text('Not sure'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Not sure'));
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpAndSettle();
    expect(find.text('2 of 15'), findsOneWidget);
    // Back shows the answer again, and Next goes on without choosing it twice.
    await tester.tap(find.text('Back'));
    await tester.pumpAndSettle();
    expect(find.text('1 of 15'), findsOneWidget);
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();
    expect(find.text('2 of 15'), findsOneWidget);
    await tester.tap(find.text('Next')); // not answered yet
    await tester.pumpAndSettle();
    expect(find.text('2 of 15'), findsOneWidget);
  });

  testWidgets('Schools lists courses and opens one', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    await open(tester, token: 'abc', server: student);
    await tester.tap(find.text('Schools'));
    await tester.pumpAndSettle();
    expect(find.text('1 course'), findsOneWidget);
    await tester.tap(find.text('Nursing Science'));
    await tester.pumpAndSettle();
    expect(find.text('See your chance of getting in'), findsOneWidget);
    expect(find.text('Easy apply'), findsOneWidget);
    expect(find.text('See my chance at every course'), findsOneWidget);
  });

  testWidgets('Schools: an amount typed in the filter becomes a chip that can be removed', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    final asked = <Uri>[];
    await open(tester, token: 'abc', server: (r) {
      if (r.url.path == '/career/explore') asked.add(r.url);
      return student(r);
    });
    await tester.tap(find.text('Schools'));
    await tester.pumpAndSettle();
    await tester.tap(find.byWidgetPredicate((w) => w is AtIcon && w.name == 'filter'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, '300000');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(find.text('₦300,000'), findsOneWidget);
    await press(tester, 'Show 1 course');
    expect(asked.last.queryParameters['maxCost'], '300000');
    expect(find.text('Up to ₦300,000'), findsOneWidget);
    await tester.tap(find.text('Up to ₦300,000'));
    await tester.pumpAndSettle();
    expect(find.text('Up to ₦300,000'), findsNothing);
    expect(asked.last.queryParameters.containsKey('maxCost'), false);
  });

  testWidgets('Workshop: search, then a type of course', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    await open(tester, token: 'abc', server: student);
    await tester.tap(find.text('Workshop'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byType(TextField));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'biology');
    await tester.pumpAndSettle();
    expect(find.text('No courses match. Try a shorter search or another type.'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'math');
    await tester.pumpAndSettle();
    expect(find.text('Post-UTME Mathematics Intensive'), findsOneWidget);
    await tester.tap(find.byWidgetPredicate((w) => w is AtIcon && w.name == 'filter'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('UTME Prep').last);
    await tester.pumpAndSettle();
    await press(tester, 'Show 1 course');
    expect(find.byWidgetPredicate((w) => w is Choice && w.label == 'UTME Prep'), findsOneWidget);
  });

  testWidgets('sign in with Google: closing the page says nothing, then it works', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    final before = GoogleSignIn.browser;
    addTearDown(() => GoogleSignIn.browser = before);
    var answer = 'com.aligntraits.app://signin?error=cancelled', url = '';
    GoogleSignIn.browser = (u) async {
      url = u;
      return answer;
    };
    Map<String, dynamic>? sent;
    await open(tester, server: (r) async {
      if (r.url.path != '/google-auth/app-exchange') return student(r);
      sent = jsonDecode(r.body) as Map<String, dynamic>;
      return reply({'ok': true, 'data': {'token': 'abc'}});
    });
    await press(tester, 'Continue with Google');
    expect(sent, null);
    expect(find.text('Pick up where you left off'), findsOneWidget);
    answer = 'com.aligntraits.app://signin?error=failed';
    await press(tester, 'Continue with Google');
    expect(find.text('Google sign in did not finish. Please try again.'), findsOneWidget);
    answer = 'com.aligntraits.app://signin?code=${'a' * 64}';
    await press(tester, 'Continue with Google');
    expect(sent!['code'], 'a' * 64);
    expect(Uri.parse(url).queryParameters['challenge'], GoogleSignIn.fingerprint('${sent!['verifier']}'));
    expect(find.text('Take the career survey.'), findsOneWidget);
  });

  testWidgets('a student without a name is asked for details', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    await open(tester, token: 'abc', server: (_) async => reply({'ok': true, 'data': {'id': '1', 'firstname': '', 'lastname': '', 'email': 'a@b.co', 'role': 'USER'}}));
    expect(find.text('Personal details'), findsOneWidget);
    await tester.tap(find.text('Continue'));
    await tester.pumpAndSettle();
    expect(find.text('Enter your first name.'), findsOneWidget);
  });

  testWidgets('a practice exam: set up, rules, two answers, then the result', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    await open(tester, token: 'abc', server: student);
    await tester.tap(find.text('Workshop'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Start'));
    await tester.pumpAndSettle();
    expect(find.text("Practise like it's exam day"), findsOneWidget);
    await tester.tap(find.text('Continue'));
    await tester.pumpAndSettle();
    expect(find.text('2 questions, 1 minute'), findsOneWidget);
    await tester.tap(find.text('Start the clock'));
    await tester.pumpAndSettle();
    expect(find.text('What is 4 + 5?'), findsOneWidget);
    await tester.tap(find.text('nine'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('book'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Finish'));
    await tester.pumpAndSettle();
    expect(find.text('Well done, Tomiwa'), findsOneWidget);
    expect(find.text('of 2 correct'), findsOneWidget);
    // A Practice try is never shown as a JAMB score.
    expect(find.text('200'), findsNothing);
  });

  testWidgets('Community opens a channel, and a message can be sent', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    await open(tester, token: 'abc', server: student);
    await tester.tap(find.text('Community'));
    await tester.pumpAndSettle();
    expect(find.text('Prepare for admission with other students'), findsOneWidget);
    expect(find.text('Next up'), findsOneWidget);
    expect(find.text('Polytechnic deadline'), findsOneWidget);
    expect(find.text('Read summary'), findsOneWidget); // news sits beside the event
    await press(tester, 'jamb-candidates');
    expect(find.text('Is the date out?'), findsOneWidget);
    expect(find.text('New messages'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'Good morning');
    await tester.pump();
    await tester.tap(find.byWidgetPredicate((w) => w is AtIcon && w.name == 'send'));
    await tester.pumpAndSettle();
    expect(find.text('Good morning'), findsOneWidget);
  });

  testWidgets('Events opens a date and sets a reminder', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    await open(tester, token: 'abc', server: student);
    await tester.tap(find.text('Community'));
    await tester.pumpAndSettle();
    await press(tester, 'All events');
    await tester.tap(find.text('Polytechnic deadline'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Remind me'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Remind me'));
    await tester.pumpAndSettle();
    expect(find.text('Reminder set'), findsNWidgets(2));
  });

  testWidgets('Profile saves by itself, and says when it did not', (tester) async {
    final account = await openSettings(tester, 'Profile');
    // Not the example number in the empty box, or the test would find both.
    expect(find.text('803 999 0142'), findsOneWidget);
    await tester.enterText(find.byType(TextField).at(0), 'Tomi');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(find.text('Saved'), findsOneWidget);
    final sent = account.body('/student/settings/profile');
    expect(sent['firstname'], 'Tomi');
    expect(sent['dob'], '2009-05-14');
    expect(sent['stateOfOrigin'], 'Ogun');

    await tester.enterText(find.byType(TextField).at(3), '12');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(find.text('Not saved'), findsOneWidget);
    expect(find.text('Enter a Nigerian phone number.'), findsOneWidget);
    await tester.tap(find.byWidgetPredicate((w) => w is RoundButton && w.label == 'Back'));
    await tester.pumpAndSettle();
    expect(find.text('Your last change is not saved'), findsOneWidget);
    await tester.tap(find.text('Leave without saving'));
    await tester.pumpAndSettle();
    expect(find.text('Profile strength'), findsOneWidget);
  });

  testWidgets('Academic records shows the results, and asks before removing one', (tester) async {
    final account = await openSettings(tester, 'Academic records');
    expect(find.text('268 out of 400'), findsOneWidget);
    await press(tester, 'Remove');
    expect(find.text('Remove your JAMB results?'), findsOneWidget);
    await press(tester, 'Remove JAMB results');
    expect(account.body('/admission-logic/academic-records/r1')['ExamType1'], '');
    expect(account.body('/student/settings/academic-details')['utmeYear'], null);
    expect(find.text('No results yet'), findsOneWidget);
  });

  testWidgets('Plans: the button opens Paystack, and coming back checks the payment', (tester) async {
    final before = openOutside, opened = <String>[];
    addTearDown(() => openOutside = before);
    openOutside = (link) async {
      opened.add('$link');
      return true;
    };
    final account = await openSettings(tester, 'Plan and billing');
    await press(tester, 'Change my plan');
    expect(find.text('Choose your plan'), findsOneWidget);
    expect(find.text('₦3,700'), findsOneWidget);
    expect(find.text('₦9,900'), findsOneWidget);
    expect(find.text('Your current plan'), findsOneWidget);
    await press(tester, 'Choose 3 months');
    expect(account.body('/monthly/payment/paystack/subscription')['paymentPlan'], 'QUARTERLY');
    expect(opened, ['https://checkout.paystack.com/abc']);
    for (final s in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused, AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
      tester.binding.handleAppLifecycleStateChanged(s);
    }
    await tester.pumpAndSettle();
    expect(account.body('/monthly/payment/check'), {'reference': 'acc_9'});
    expect(find.text('Finish paying on Paystack'), findsOneWidget);
    await press(tester, 'I have paid, check again');
    expect(find.textContaining('We are waiting for your payment.'), findsOneWidget);
    account.paystack = 'paid';
    await press(tester, 'I have paid, check again');
    expect(find.text('Your courses are unlocked'), findsOneWidget);
  });

  testWidgets('Plan and billing: a school code works', (tester) async {
    final account = await openSettings(tester, 'Plan and billing');
    expect(find.text('Full Year Access Plan'), findsOneWidget);
    expect(find.text('100 days left'), findsOneWidget);
    await press(tester, 'School code');
    await tester.enterText(find.byType(TextField), 'k7q-2px');
    await tester.pumpAndSettle();
    await press(tester, 'Unlock my courses');
    expect(account.body('/school-codes/redeem')['code'], 'K7Q2PX');
    expect(find.text("You're covered by Sample School"), findsOneWidget);
  });

  testWidgets('an account can be set to be deleted, and kept again', (tester) async {
    await openSettings(tester, 'Password and security');
    await press(tester, 'Delete my account');
    expect(find.text('You have the Full Year Access Plan'), findsOneWidget);
    await tester.ensureVisible(find.byType(TextField));
    await tester.enterText(find.byType(TextField), 'DELETE');
    await tester.pumpAndSettle();
    await press(tester, 'Delete in 3 days');
    expect(find.text('Deletion requested.'), findsOneWidget);
    await press(tester, 'Keep my account');
    expect(find.text('Deletion requested.'), findsNothing);
  });

  testWidgets('Google Play: its own price, a cancelled payment, then a paid one', (tester) async {
    final shop = PretendPlay();
    play.store = shop;
    AppConfig.payOnWeb = false;
    addTearDown(() {
      play.store = null;
      AppConfig.payOnWeb = true;
    });
    final account = await openSettings(tester, 'Plan and billing', google: true);
    await press(tester, 'Change my plan');
    expect(find.text('₦3,700'), findsOneWidget);
    expect(find.text('₦10,500.00'), findsOneWidget);
    expect(find.text('₦9,900'), findsNothing);
    expect(find.text('One payment, through Google Play. It does not renew by itself.'), findsOneWidget);

    await tester.ensureVisible(find.text('Choose 3 months'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Choose 3 months'));
    await tester.pump();
    expect(shop.bought, [('three_months', 'tag')]);
    shop.say('', '', BuyState.cancelled);
    await tester.pumpAndSettle();
    expect(find.text('Choose 3 months'), findsOneWidget);

    await tester.tap(find.text('Choose 3 months'));
    await tester.pump();
    shop.say('three_months', 'token-1', BuyState.bought);
    await tester.pumpAndSettle();
    expect(account.body('/monthly/payment/google/confirm'), {'productId': 'three_months', 'purchaseToken': 'token-1'});
    expect(find.text('Your courses are unlocked'), findsOneWidget);
  });

  testWidgets('the bell: an empty list says so', (tester) async {
    await openBell(tester, []);
    expect(find.text('You are up to date'), findsOneWidget);
    expect(find.text('See coming dates'), findsOneWidget);
  });

  testWidgets('the bell: sections, what changed on a course, then mark all as read', (tester) async {
    final account = await openBell(tester, bellLines());
    for (final t in ['All 2', 'Courses 1', 'Messages 1', 'Today', 'This week', 'Earlier']) {
      expect(find.text(t), findsOneWidget, reason: t);
    }
    await press(tester, 'A saved course has a new cut-off');
    expect(find.text('What changed'), findsOneWidget);
    expect(find.text('75%'), findsOneWidget);
    expect(find.text('67%'), findsOneWidget);
    expect(find.text('Cut-off 245'), findsOneWidget);
    expect(find.text('Realistic match'), findsOneWidget);
    await tester.tap(find.byWidgetPredicate((w) => w is RoundButton && w.icon == 'back').last);
    await tester.pumpAndSettle();
    expect(account.body('/notifications/read'), {'ids': ['n1']});
    expect(find.text('All 1'), findsOneWidget);
    await press(tester, 'Mark all as read');
    expect(account.body('/notifications/read'), {'all': true});
    expect(find.text('All'), findsOneWidget);
    expect(find.text('Mark all as read'), findsNothing);
  });

  testWidgets('the bell: press and hold turns off channel posts, and removes a line', (tester) async {
    final account = await openBell(tester, bellLines());
    const posts = '12 new posts in #jamb-candidates';
    await tester.longPress(find.text(posts));
    await tester.pumpAndSettle();
    expect(find.text('Open the channel'), findsOneWidget);
    await press(tester, 'Turn off channel posts');
    expect(account.body('/notifications/settings'), {'posts': false});
    await tester.longPress(find.text(posts));
    await tester.pumpAndSettle();
    await press(tester, 'Remove');
    expect(find.text(posts), findsNothing);
  });

  testWidgets('the bell: a line about a channel opens the channel', (tester) async {
    await openBell(tester, bellLines());
    await press(tester, '12 new posts in #jamb-candidates');
    expect(find.text('Is the date out?'), findsOneWidget);
    await tester.tap(find.byWidgetPredicate((w) => w is RoundButton && w.icon == 'back').last);
    await tester.pumpAndSettle();
  });

  testWidgets('Notification settings: a group goes off, payments and security cannot', (tester) async {
    final account = await openSettings(tester, 'Notifications');
    await tick(tester, 'Messages, phone');
    expect(account.body('/notifications/settings'), {'phone': {'messages': false}});
    expect(find.text('Saved'), findsOneWidget);
    await tick(tester, 'Admission dates, email');
    expect(account.body('/notifications/settings'), {'email': {'dates': false}});
    // Never emailed, so there is no box. Course changes cannot be turned off, so there is no row.
    expect(find.byWidgetPredicate((w) => w is Semantics && w.properties.label == 'Messages, email'), findsNothing);
    expect(find.text('My courses'), findsNothing);
    final before = account.sent.length;
    await tick(tester, 'Payments and security, phone');
    expect(account.sent.length, before);
    expect(find.text('9:00 p.m.'), findsOneWidget);
    await press(tester, 'Quiet time');
    expect(account.body('/notifications/settings'), {'quiet': {'on': false}});
    expect(find.text('9:00 p.m.'), findsNothing);
  });

  testWidgets('Home: a changed course is the next step, and a plan that ends soon can be extended later', (tester) async {
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    final account = Account()
      ..changed = true
      ..planDays = 3;
    await open(tester, token: 'abc', server: account.call);
    expect(find.text('See what changed'), findsOneWidget);
    expect(find.text('Your plan ends in 3 days'), findsOneWidget);
    await tester.tap(find.byWidgetPredicate((w) => w is RoundButton && w.icon == 'x'));
    await tester.pumpAndSettle();
    expect(find.text('Your plan ends in 3 days'), findsNothing);
    // Tapped where it is: scrolling it to the very top would put it under Home's small white bar.
    await tester.tap(find.text('See my new chance'));
    await tester.pumpAndSettle();
    expect(find.text('Cut-off 235'), findsOneWidget);
    await tester.tap(find.byWidgetPredicate((w) => w is RoundButton && w.icon == 'back').last);
    await tester.pumpAndSettle();
    expect(find.text('See what changed'), findsNothing);
    expect(account.sent.any((r) => r.url.path == '/career/changes/seen'), true);
  });

  testWidgets('phone alerts are offered on the first Home, and a test alert can be sent', (tester) async {
    usePush();
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    final account = Account();
    await open(tester, token: 'abc', server: account.call);
    expect(find.text("Don't miss a date that matters"), findsOneWidget);
    await tester.tap(find.text('Turn on reminders'));
    await tester.pumpAndSettle();
    expect(find.text("Don't miss a date that matters"), findsNothing);
    expect(account.body('/notifications/device'), {'fid': 'phone-1'});
    expect(push.on, true);
    expect(await push.shouldAsk(), false);
    await tester.pump(const Duration(seconds: 5)); // the small message at the bottom goes away
    await tester.pumpAndSettle();
    await tester.tap(find.text('TA').first);
    await tester.pumpAndSettle();
    await press(tester, 'Notifications');
    await press(tester, 'Send me a test alert');
    expect(account.sent.last.url.path, '/notifications/test');
    expect(find.text('On its way. Close the app now to see it arrive.'), findsOneWidget);
  });

  testWidgets('a new version is offered once, and a must update stops the old one', (tester) async {
    final before = openOutside, opened = <String>[], asked = <Uri>[];
    updates.build = 101;
    addTearDown(() {
      openOutside = before;
      updates.build = 0;
      updates.forget();
    });
    openOutside = (link) async {
      opened.add('$link');
      return true;
    };
    var least = 0;
    Future<http.Response> server(http.Request r) async {
      if (r.url.path != '/app/latest') return student(r);
      asked.add(r.url);
      return reply({'ok': true, 'data': {'offered': true, 'hasApp': true, 'versionName': '1.0.1', 'build': 102, 'size': 60817408, 'notes': 'Practice exams open faster.', 'minBuild': least}});
    }

    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true});
    await open(tester, token: 'abc', server: server);
    expect(asked.first.queryParameters['build'], '101');
    expect(find.text('A new version is ready'), findsOneWidget);
    expect(find.text('Version 1.0.1 · 58 MB'), findsOneWidget);
    expect(find.text('Practice exams open faster.'), findsOneWidget);
    await press(tester, 'Update AlignTraits');
    expect(opened, ['https://aligntraits.com/app']);
    // Opened again the same day: quiet.
    await tester.pumpWidget(const SizedBox());
    await open(tester, token: 'abc', server: server);
    expect(find.text('A new version is ready'), findsNothing);
    // The old version shows wrong cut-offs: it stops.
    least = 102;
    await tester.pumpWidget(const SizedBox());
    await open(tester, token: 'abc', server: server);
    expect(find.text('Time for a quick update'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('Time for a quick update'), findsOneWidget);
  });

  testWidgets('after Not now a pop up comes two weeks later, and shows the way when the phone will not ask', (tester) async {
    usePush(agrees: false);
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true, 'push_asked_1': true, 'push_next_1': 1});
    await open(tester, token: 'abc', server: Account().call);
    expect(find.text('Let us remind you to practise'), findsOneWidget);
    await press(tester, 'Turn on reminders');
    expect(find.text('Turn on notifications in your phone'), findsOneWidget);
    await press(tester, 'Not now');
    expect(find.text('Let us remind you to practise'), findsNothing);
    expect(await push.due(), Ask.nothing);
  });

  testWidgets('an alert while the app is open is one card, and never during a practice exam', (tester) async {
    final phone = usePush();
    phone.says = true;
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true, 'push_yes_1': true});
    final account = Account()..bell = bellLines();
    await open(tester, token: 'abc', server: account.call);
    const alert = {'to': 'notice', 'id': 'n1', 'kind': 'course-change', 'group': 'courses', 'title': 'A saved course has a new cut-off', 'link': '{"to":"course-change","courseId":"c1","since":"2026-12-24T08:00:00.000Z"}'};
    push.hush(true);
    phone.arrive(alert);
    await tester.pumpAndSettle();
    expect(find.text('Just now'), findsNothing);
    push.hush(false);
    phone.arrive(alert);
    await tester.pumpAndSettle();
    expect(find.text('Just now'), findsOneWidget);
    await tester.tap(find.text('Just now'));
    await tester.pumpAndSettle();
    expect(find.text('Just now'), findsNothing);
    expect(find.text('Cut-off 245'), findsOneWidget);
    expect(account.body('/notifications/read'), {'ids': ['n1']});
  });

  testWidgets('a morning summary opens the bell, and a card leaves by itself', (tester) async {
    final phone = usePush();
    phone.says = true;
    SharedPreferences.setMockInitialValues({'installed': true, 'intro_seen': true, 'push_yes_1': true});
    await open(tester, token: 'abc', server: (Account()..bell = bellLines()).call);
    phone.arrive(const {'to': 'bell', 'title': '2 updates for you'});
    await tester.pumpAndSettle();
    expect(find.text('2 updates for you'), findsOneWidget);
    await tester.pump(const Duration(seconds: 6));
    await tester.pumpAndSettle();
    expect(find.text('2 updates for you'), findsNothing);
    phone.tap(const {'to': 'bell', 'title': '2 updates for you'});
    await tester.pumpAndSettle();
    expect(find.text('All 2'), findsOneWidget);
  });

  testWidgets('a channel can be paused for 8 hours from its menu', (tester) async {
    await openBell(tester, bellLines());
    await press(tester, '12 new posts in #jamb-candidates');
    await tester.tap(find.byWidgetPredicate((w) => w is RoundButton && w.icon == 'dots'));
    await tester.pumpAndSettle();
    await press(tester, 'Pause for 8 hours');
    await tester.tap(find.byWidgetPredicate((w) => w is RoundButton && w.icon == 'dots'));
    await tester.pumpAndSettle();
    expect(find.text('Turn this channel back on'), findsOneWidget);
    await tester.tapAt(const Offset(195, 60));
    await tester.pumpAndSettle();
    await tester.tap(find.byWidgetPredicate((w) => w is RoundButton && w.icon == 'back').last);
    await tester.pumpAndSettle();
  });
}
