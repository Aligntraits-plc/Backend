import 'package:shared_preferences/shared_preferences.dart';

import '../data/read.dart';
import 'api.dart';

/// A newer version on aligntraits.com/app.
class AppUpdate {
  const AppUpdate({required this.version, required this.build, required this.size, required this.notes, required this.must});
  final String version, notes;
  final int build, size;

  /// This version is too old to go on with, for example because it shows wrong cut-offs.
  final bool must;
}

/// Asks the server, when the app opens, whether there is a newer version. The question also tells
/// AlignTraits that this student has the app, so the website stops offering it.
class Updates {
  Updates({this.build = const int.fromEnvironment('APP_BUILD'), this.fromPlay = const bool.fromEnvironment('PLAY_STORE')});

  /// The number GitHub gives each build. Without one (a build made by hand) nothing is asked.
  int build;

  /// Google Play updates its own version, and does not allow an app to send people elsewhere for one.
  bool fromPlay;

  static const _quiet = Duration(days: 3), _again = Duration(hours: 1);
  DateTime? _askedAt;
  AppUpdate? _found;

  static String _later(int build) => 'update_later_$build';

  /// Forgets the last answer. A new sign in asks again.
  void forget() => _askedAt = null;

  Future<AppUpdate?> check(Api api) async {
    if (build <= 0) return null;
    final at = _askedAt;
    if (at == null || DateTime.now().difference(at) > _again) {
      _askedAt = DateTime.now();
      try {
        final d = mapOrNull((await api.get('/app/latest?build=$build'))['data']) ?? const {};
        final latest = numOrNull(d['build'])?.toInt() ?? 0, least = numOrNull(d['minBuild'])?.toInt() ?? 0;
        _found = fromPlay || d['offered'] != true || latest <= build
            ? null
            : AppUpdate(version: str(d['versionName']), build: latest, size: numOrNull(d['size'])?.toInt() ?? 0, notes: str(d['notes']), must: least > build);
      } on ApiError {
        _askedAt = null; // no connection, or the server is busy: next time
        _found = null;
      }
    }
    final u = _found;
    if (u == null || u.must) return u;
    final said = (await SharedPreferences.getInstance()).getInt(_later(u.build));
    return said != null && DateTime.now().millisecondsSinceEpoch - said < _quiet.inMilliseconds ? null : u;
  }

  /// "Later": the same version is offered again after three days.
  Future<void> later(AppUpdate u) async => (await SharedPreferences.getInstance()).setInt(_later(u.build), DateTime.now().millisecondsSinceEpoch);
}

final updates = Updates();
