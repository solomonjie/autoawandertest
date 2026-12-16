export class LeaderboardService {
  constructor({ repository, clock = () => new Date() }) {
    this.repo = repository;
    this.clock = clock;
  }

  getLeaderboard() {
    const rows = this.repo.queryLeaderboard();
    const items = rows.map((row, index) => ({
      rank: index + 1,
      nickname: row.nickname,
      highestScore: row.highestScore,
      achievedAt: row.achievedAt,
    }));
    return {
      generatedAt: this.clock().toISOString(),
      items,
    };
  }
}
