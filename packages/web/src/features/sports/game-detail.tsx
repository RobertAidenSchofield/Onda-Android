import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { BiPlay } from 'react-icons/bi';
import { Button } from '@aiostreams/ui/button';
import { Modal } from '@aiostreams/ui/modal';
import { cn } from '@aiostreams/ui/core/styling';
import { clockTime } from '@/lib/format';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import type { MatchChannel, MatchTier } from './match-channels';
import { fixtureStatus, hasScore } from './match-badge';
import { fixtureWash, LiveTag, TeamCrest } from './fixture-card';
import type { SportsFixture } from './sports';

export type GameChannel = MatchChannel & { channel: BaseItemDto };

function tierLabel(tier: MatchTier): string {
  switch (tier) {
    case 'headline':
    case 'split':
      return t`Guide lists this game`;
    case 'description':
      return t`Part of a multi-game broadcast`;
    case 'channelName':
      return t`Channel name matches`;
  }
}

/**
 * A game in full, as Apple TV's game screen opens it: the teams, the score and
 * the clock over the teams' colours, then the channels whose guide carries it,
 * best first. Watch tunes the best one where it alone is the clear match.
 */
export function GameDetail({
  fixture,
  channels,
  hideScores,
  onWatch,
  onClose,
}: {
  fixture: SportsFixture | null;
  channels: GameChannel[];
  hideScores?: boolean;
  onWatch(channel: BaseItemDto): void;
  onClose(): void;
}) {
  const best = channels[0];
  return (
    <Modal
      data-ui="dialog"
      data-name="game-detail"
      open={!!fixture}
      onOpenChange={(open) => !open && onClose()}
      contentClass="max-w-2xl overflow-hidden p-0"
    >
      {fixture && (
        <div className="flex flex-col">
          <div
            className="flex flex-col gap-4 px-6 pb-6 pt-8"
            style={{ background: fixtureWash(fixture, 0.45) }}
          >
            <div className="flex items-center gap-2 pe-10 text-sm font-semibold text-white/70">
              {fixture.leagueLogo && (
                <img src={fixture.leagueLogo} alt="" className="size-5 object-contain" />
              )}
              {fixture.leagueName}
              <span className="ms-auto">
                {fixture.state === 'live' ? (
                  <LiveTag />
                ) : (
                  new Date(fixture.startMs).toLocaleDateString(undefined, {
                    weekday: 'short',
                    day: 'numeric',
                    month: 'short',
                  })
                )}
              </span>
            </div>
            <div className="flex items-center">
              <Side team={fixture.home} />
              <div className="flex w-36 flex-none flex-col items-center gap-1">
                <span className="text-4xl font-bold tabular-nums">
                  {!hideScores && hasScore(fixture)
                    ? `${fixture.home?.score ?? 0} – ${fixture.away?.score ?? 0}`
                    : fixture.state === 'scheduled'
                      ? clockTime(fixture.startMs)
                      : t`vs`}
                </span>
                <span
                  className={cn(
                    'text-sm font-semibold',
                    fixture.state === 'live' ? 'text-red-300' : 'text-white/60'
                  )}
                >
                  {fixture.state === 'scheduled' ? '' : fixtureStatus(fixture)}
                </span>
              </div>
              <Side team={fixture.away} />
            </div>
          </div>
          <div className="flex max-h-[45dvh] flex-col gap-3 overflow-y-auto p-6">
            {best ? (
              <>
                <p className="text-xs font-semibold uppercase tracking-wide text-[--muted]">
                  <Trans>On your channels</Trans>
                </p>
                {channels.map((c, i) => (
                  <Button
                    key={c.channelId}
                    data-ui="game-channel"
                    intent={i === 0 ? 'white' : 'gray-subtle'}
                    className="h-auto justify-start rounded-xl px-4 py-3 text-start"
                    leftIcon={<BiPlay className="text-xl" />}
                    autoFocus={i === 0}
                    onClick={() => onWatch(c.channel)}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-semibold">
                        {c.channel.ChannelNumber && (
                          <span className="tabular-nums">{c.channel.ChannelNumber} · </span>
                        )}
                        {c.channel.Name}
                      </span>
                      <span className="truncate text-xs opacity-70">
                        {[
                          c.startMs !== undefined && clockTime(c.startMs),
                          c.title,
                          !c.title && tierLabel(c.tier),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                  </Button>
                ))}
              </>
            ) : (
              <p className="text-sm text-[--muted]">
                {fixture.state === 'final' || fixture.state === 'postponed' ? (
                  <Trans>This game isn't on your channels' guides.</Trans>
                ) : (
                  <Trans>
                    No channel's guide lists this game yet. Guides often add a game
                    a day or two before it.
                  </Trans>
                )}
              </p>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

function Side({ team }: { team: SportsFixture['home'] }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center gap-2 text-center">
      <TeamCrest team={team} className="size-20" />
      <span className="max-w-full truncate text-lg font-semibold">{team?.name}</span>
    </div>
  );
}
