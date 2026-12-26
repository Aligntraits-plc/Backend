import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../config.dart';
import '../core/logo.dart';
import '../core/parts.dart';
import '../core/signals.dart';
import '../core/theme.dart';
import '../core/updates.dart';
import '../core/widgets.dart';
import 'legal.dart';

/// Tells the student about a newer version: a sheet they can put off, or a page when they must update.
Future<void> showUpdate(BuildContext context, AppUpdate u) async {
  if (u.must) return openPage<void>(context, const MustUpdatePage());
  await updates.later(u); // counted as seen, however the sheet is closed
  if (!context.mounted) return;
  final yes = await showAtSheet<bool>(context, builder: (_) => _NewVersion(u));
  if ((yes ?? false) && context.mounted) await _download(context);
}

Future<void> _download(BuildContext context) => openLink(context, '${AppConfig.site}/app');

class _NewVersion extends StatelessWidget {
  const _NewVersion(this.update);
  final AppUpdate update;

  @override
  Widget build(BuildContext context) => SingleChildScrollView(
        child: Stacked([
          Row(children: [
            Container(
              width: 56,
              height: 56,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: C.navy, borderRadius: BorderRadius.circular(13)),
              child: const ExcludeSemantics(child: BrandSymbol(width: 35)),
            ),
            const SizedBox(width: 14),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Semantics(header: true, child: Text('A new version is ready', style: T.h2(C.ink, 22))),
                const SizedBox(height: 2),
                Text('Version ${update.version}${update.size > 0 ? ' · ${(update.size / 1048576).round()} MB' : ''}', style: T.small()),
              ]),
            ),
          ]),
          if (update.notes.isNotEmpty)
            AtCard(
              color: C.mist,
              border: C.mist,
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('What is new', style: T.small(C.slate, FontWeight.w700)),
                const SizedBox(height: 4),
                Text(update.notes, style: T.body(C.ink, 15)),
              ]),
            ),
          Text('Download it from aligntraits.com and install it on top. Your account and saved courses stay.', style: T.body(C.slate, 15)),
          AtButton('Update AlignTraits', onTap: () => Navigator.pop(context, true)),
          AtButton('Later', kind: Kind.plain, height: 44, onTap: () => Navigator.pop(context, false)),
        ], gap: 14),
      );
}

/// The old version stops here until the student updates.
class MustUpdatePage extends StatelessWidget {
  const MustUpdatePage({super.key});

  @override
  Widget build(BuildContext context) => PopScope(
        canPop: false,
        child: AnnotatedRegion<SystemUiOverlayStyle>(
          value: kLightIcons,
          child: Scaffold(
            backgroundColor: C.navy,
            body: CustomPaint(
              painter: RingsPainter(center: const Alignment(0, -.31), radii: const [110, 160, 220, 290, 370], strength: .5),
              child: SafeArea(
                child: LayoutBuilder(
                  builder: (context, box) => SingleChildScrollView(
                    padding: const EdgeInsets.fromLTRB(28, 24, 28, 28),
                    child: ConstrainedBox(
                      constraints: BoxConstraints(minHeight: box.maxHeight > 52 ? box.maxHeight - 52 : 0),
                      child: Column(mainAxisAlignment: MainAxisAlignment.spaceBetween, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                        SizedBox(height: box.maxHeight * .16),
                        Column(children: [
                          const BrandSymbol(width: 190),
                          const SizedBox(height: 72),
                          Semantics(header: true, child: Text('Time for a quick update', textAlign: TextAlign.center, style: T.h1(Colors.white, 30))),
                          const SizedBox(height: 14),
                          Text('This version is too old to show correct cut-offs. Your account and saved courses are safe.', textAlign: TextAlign.center, style: T.body(C.onNavy, 16)),
                        ]),
                        Padding(padding: const EdgeInsets.only(top: 32), child: AtButton('Update AlignTraits', kind: Kind.gold, onTap: () => _download(context))),
                      ]),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
}
