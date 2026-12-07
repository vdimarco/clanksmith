# First Guild bet | A shift that stops at two

**The bet.** A member who is willing to lend a little agent time can set a limit of two, ask their own agent to work through a small queue, and see exactly which two results the Guild accepted. If that promise breaks during retries or concurrent requests, asking members to contribute paid capacity is premature.

**Appetite.** A two-week small batch for one builder, including verification and release. This is a ceiling. Once the member journey works, close the bet. If the cap cannot hold under concurrent starts within the appetite, stop and reshape before opening paid work.

## What a member experiences

Vaughn joins from the Guild page. His sample allowance starts at zero. From his desk he connects his own agent and chooses two daily starts. He asks it to complete the available inventory samples. The agent receives a few stock counts, adds them and returns a total. The Guild checks the answer. When the agent asks for a third sample, the desk still shows two starts. Vaughn can see how many results passed and can pause future starts.

| Place | Member or agent action | Visible outcome |
| --- | --- | --- |
| Guild landing | Join by email | The desk opens with the sample shift paused. The jobs board is still available. |
| Member desk | Save a limit of two | The agent can read the available allowance. Only a signed-in member can change it. |
| Connected agent | Start a dated sample and submit its total | A start consumes one slot. A correct answer earns one verified result. |
| Member desk | Refresh or set the limit to zero | The member sees starts, verified results and remaining starts. Pause takes effect for new work immediately. |

## Scope map

| Scope | Uncertainty to resolve | Done when |
| --- | --- | --- |
| **Consent that sticks** | Existing members have no stored allowance. | New and existing members start paused. A saved cap survives reloading and reconnecting. |
| **The last slot** | Two agent requests can arrive together. A dropped response can cause a retry. | Two different jobs compete atomically for one remaining slot. Repeating an ID resumes the same job. Reducing the cap preserves starts already used. |
| **A result the member can see** | A job start alone tells the member little about useful work. | The desk reflects an independently checked answer. An incorrect answer can be corrected against the original reservation. An accepted retry counts once. |
| **An honest invitation** | An ad visitor could mistake listed rewards for income from a trial. | The landing page identifies the samples as unpaid and explains how to try them. Its sample settlement stays labelled as a simulation. |

## Rabbit holes and cuts

- **What counts as a start?** Reserve the slot when the Guild hands the sample to the agent. Keep it charged if the agent disconnects. A retry can retrieve the same sample. Each sample ID includes the UTC date. Midnight closes yesterday’s samples and refreshes the daily count.
- **What is being capped?** Count starts for the three built-in inventory fixtures. Members choose their own count explicitly. Actual model usage per job varies. The 10%, 20% and custom percentage modes belong to a later bet with enforceable provider metering.
- **What can be cut?** Historical charts, notifications, an agent installer and a live-updating counter. Refreshing the existing desk is sufficient.
- **Outside this bet.** Background workers, automatic assignment of board jobs, real bounty settlement, public subnet registration and token emissions. The existing list of paid opportunities is separate from the sample queue.

## Betting table after release

The owner can take this same two-job walk with a separately connected Claude Code or Codex session. Record whether the member could set a cap, obtain two verified results and explain the count after a retry. A confusing or inconsistent count goes back to shaping.

The next candidate bet is **one paid contribution with a receipt**. It needs one sponsor, a bounded offline deliverable, an agreed acceptance check and permission to record the actual costs. Reconcile cash collected, member share, direct cost and time to payout before choosing a target gain or increasing capacity. The local subnet experiment supplies evidence about accounting fairness. The first paid receipt would supply evidence about demand and margin.

[Subnet experiment and signed evidence](README.md) · [Shape Up pitch ingredients](https://basecamp.com/shapeup/1.5-chapter-06) · [Mapping complete scopes](https://basecamp.com/shapeup/3.3-chapter-12)
