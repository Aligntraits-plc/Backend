import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/play.dart';
import '../core/push.dart';
import '../core/session.dart';
import '../core/signals.dart';
import '../core/theme.dart';
import '../core/updates.dart';
import '../core/widgets.dart';
import '../data/notifications.dart';
import '../data/read.dart';
import 'community/chat_parts.dart' show Poller;
import 'community/community_tab.dart';
import 'home/home_screen.dart';
import 'notifications/ask_page.dart';
import 'notifications/banner.dart';
import 'notifications/notifications_screen.dart';
import 'notifications/open_notice.dart';
import 'path/path_tab.dart';
import 'schools/explore_tab.dart';
import 'update_app.dart';
import 'workshop/workshop_tab.dart';

/// The five tabs. Each keeps its place when the student moves between them.
class Shell extends StatefulWidget {
  const Shell({super.key});
  @override
  State<Shell> createState() => _ShellState();
}

class _ShellState extends State<Shell> with WidgetsBindingObserver {
  late final _poll = Poller(const Duration(minutes: 1), _countAll);
  int _unread = 0;
  final _opened = <AppTab>{AppTab.home};
  bool _started = false, _offered = false;
  StreamSubscription<PlayResult>? _google;
  StreamSubscription<Json>? _arrived, _tapped;

  static const _names = {
    AppTab.home: ('home', 'Home'),
    AppTab.path: ('path', 'Career path'),
    AppTab.schools: ('school', 'Schools'),
    AppTab.workshop: ('book', 'Workshop'),
    AppTab.community: ('community', 'Community'),
  };

  @override
  void initState() {
    super.initState();
    // A new sign in starts on Home, whatever the last student was looking at.
    currentTab.value = AppTab.home;
    pathPage.value = (courses: false, career: null);
    practiceScore.value = null;
    bellCount.value = 0;
    pausedChannels.value = const {};
    refreshOnReturn = false;
    updates.forget();
    _arrived = push.arrived.listen(_alert);
    _tapped = push.tapped.listen(_open);
    currentTab.addListener(_moved);
    communityChanged.addListener(_countUnread);
    WidgetsBinding.instance.addObserver(this);
    // A plan from an earlier Google payment can come on at any moment.
    _google = play.results.listen((r) {
      if (mounted && r.end == PlayEnd.paid && !play.watched) toast(context, r.message);
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    unawaited(_alerts(SessionScope.of(context))); // once the student's name has arrived
    if (_started) return;
    _started = true;
    unawaited(_countAll());
    _poll.start();
    unawaited(play.start(SessionScope.read(context)));
  }

  Future<void> _alerts(Session s) async {
    await push.start(s);
    await _offer();
  }

  bool get _onTop => mounted && (ModalRoute.of(context)?.isCurrent ?? false);

  /// When the app opens: a newer version, or else phone alerts. One at a time, and never on top of
  /// another page, such as a practice exam, the survey or a payment.
  Future<void> _offer() async {
    if (_offered || refreshOnReturn || !mounted) return;
    final update = await updates.check(SessionScope.read(context).api);
    if (_offered || !_onTop) return;
    if (update != null) {
      _offered = true;
      return showUpdate(context, update);
    }
    final ask = await push.due();
    if (ask == Ask.nothing || _offered || !_onTop) return;
    _offered = true;
    await (ask == Ask.page ? askForAlerts(context) : remindToTurnOn(context));
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) return;
    // Finishes a Google payment that was cut off, or tries again if Google Play was not ready.
    unawaited(play.selling ? play.recover() : play.start(SessionScope.read(context)));
    _offered = false;
    unawaited(push.check().then((_) => _offer()));
    if (refreshOnReturn) {
      refreshOnReturn = false;
      unawaited(SessionScope.read(context).refresh());
      studentDataChanged.ping();
      resultsChanged.ping();
    }
  }

  @override
  void dispose() {
    _poll.stop();
    unawaited(_google?.cancel());
    unawaited(_arrived?.cancel());
    unawaited(_tapped?.cancel());
    hideBanner();
    play.stop();
    communityChanged.removeListener(_countUnread);
    currentTab.removeListener(_moved);
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  void _moved() {
    final again = _opened.contains(AppTab.community);
    setState(() => _opened.add(currentTab.value));
    if (again && currentTab.value == AppTab.community) communityChanged.ping(); // fresh each visit
  }

  /// An alert while the app is open. During a practice exam or the survey only the bell counts it.
  void _alert(Json d) {
    if (!mounted) return;
    unawaited(_countBell());
    if (!push.hushed) showBanner(context, Notice.alert(d), () => _open(d));
  }

  /// The student tapped an alert, on the lock screen or in the app.
  Future<void> _open(Json d) async {
    if (!mounted) return;
    if (d['to'] == 'bell') return openPage<void>(context, const NotificationsScreen());
    final n = Notice.alert(d), api = SessionScope.read(context).api;
    if (n.id.isNotEmpty) {
      unawaited(() async {
        try {
          await api.post('/notifications/read', {'ids': [n.id]});
        } on ApiError {
          return; // it stays unread
        }
        if (mounted) await _countBell();
      }());
    }
    await openNotice(context, n);
  }

  Future<void> _countAll() => Future.wait([_countUnread(), _countBell()]);

  Future<void> _countBell() async {
    try {
      final d = mapOrNull((await SessionScope.read(context).api.get('/notifications/count'))['data']), n = d?['unread'];
      if (!mounted || n is! num) return;
      bellCount.value = n.toInt();
      pausedChannels.value = {
        for (final MapEntry(:key, :value) in (mapOrNull(d?['paused']) ?? const <String, dynamic>{}).entries)
          if (dateOrNull(value) case final until?) key: until,
      };
    } on ApiError {
      // The bell opens without its number.
    }
  }

  Future<void> _countUnread() async {
    try {
      final res = await SessionScope.read(context).api.get('/community/summary');
      final n = ((res['data'] as Map?)?['unread'] as Map?)?['total'];
      if (!mounted || n is! num || n.toInt() == _unread) return;
      setState(() => _unread = n.toInt());
      if (_opened.contains(AppTab.community)) communityChanged.ping();
    } on ApiError {
      // The number on the tab can wait. Nothing to tell the student.
    }
  }

  Widget _page(AppTab tab) => switch (tab) {
        AppTab.home => const HomeScreen(),
        AppTab.path => const PathTab(),
        AppTab.schools => const ExploreTab(),
        AppTab.workshop => const WorkshopTab(),
        AppTab.community => const CommunityTab(),
      };

  @override
  Widget build(BuildContext context) {
    final tab = currentTab.value;
    return PopScope(
      // The phone's back button returns to Home before it leaves the app.
      canPop: tab == AppTab.home,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) currentTab.value = AppTab.home;
      },
      child: Scaffold(
        body: IndexedStack(index: tab.index, children: [
          for (final t in AppTab.values) TickerMode(enabled: t == tab, child: _opened.contains(t) ? _page(t) : const SizedBox.shrink()),
        ]),
        bottomNavigationBar: _bar(tab),
      ),
    );
  }

  Widget _bar(AppTab tab) => Material(
        color: Colors.white,
        shape: const Border(top: BorderSide(color: C.line)),
        child: SafeArea(
          top: false,
          child: MediaQuery.withClampedTextScaling(
            maxScaleFactor: 1.15,
            child: Row(children: [
              for (final MapEntry(key: t, value: (icon, label)) in _names.entries) Expanded(child: _button(t, icon, label, on: t == tab)),
            ]),
          ),
        ),
      );

  Widget _button(AppTab t, String icon, String label, {required bool on}) {
    final unread = t == AppTab.community && !on ? _unread : 0;
    return Semantics(
      selected: on,
      button: true,
      label: unread > 0 ? '$label, $unread unread' : label,
      excludeSemantics: true,
      child: InkResponse(
        onTap: () {
          HapticFeedback.selectionClick();
          currentTab.value = t;
        },
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          AnimatedContainer(
            duration: const Duration(milliseconds: 180),
            width: on ? 28 : 0,
            height: 3,
            decoration: const BoxDecoration(color: C.gold, borderRadius: BorderRadius.vertical(bottom: Radius.circular(3))),
          ),
          const SizedBox(height: 9),
          SizedBox(
            height: 28,
            child: Stack(clipBehavior: Clip.none, alignment: Alignment.center, children: [
              AtIcon(icon, color: on ? C.navy : C.slate, accent: on ? C.gold : null),
              if (unread > 0) Positioned(top: -4, right: -14, child: CountBadge(unread)),
            ]),
          ),
          const SizedBox(height: 4),
          Text(label, maxLines: 1, style: T.tiny(on ? C.navy : C.slate, on ? FontWeight.w700 : FontWeight.w500)),
          const SizedBox(height: 8),
        ]),
      ),
    );
  }
}
