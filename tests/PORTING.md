# Porting map: Python 0.2.0 tests to TypeScript 0.3.0 tests

Every one of the 127 test methods in the Python suite (`tests/test_*.py`, removed in this branch) has a TypeScript counterpart that asserts the same outcome, exit status included. No Python test was dropped. Python lives at tag `v0.2.0` if you want to read the originals.

Names in the third column are the `test(...)` titles in the file named in the second column. "Note" says where the mechanics differ; a blank note means a direct translation (the service layer is async now, so assertions are awaited).

| Python test (file::class::method) | TS file | TS test | Note |
|---|---|---|---|
| `test_app.py::RadioServiceTests::test_add_downloaded_station_commits_after_download` | `app.test.ts` | add downloaded station commits after download |  |
| `test_app.py::RadioServiceTests::test_add_live_station_does_not_download` | `app.test.ts` | add live station does not download |  |
| `test_app.py::RadioServiceTests::test_duplicate_id_does_not_download_twice` | `app.test.ts` | duplicate id does not download twice |  |
| `test_app.py::RadioServiceTests::test_live_station_becomes_downloaded_when_replay_is_ready` | `app.test.ts` | live station becomes downloaded when replay is ready |  |
| `test_app.py::RadioServiceTests::test_upcoming_and_processing_live_streams_do_not_start` | `app.test.ts` | upcoming and processing live streams do not start |  |
| `test_app.py::RadioServiceTests::test_missing_downloaded_audio_is_recovered` | `app.test.ts` | missing downloaded audio is recovered |  |
| `test_app.py::RadioServiceTests::test_switch_stops_current_station_before_starting_next` | `app.test.ts` | switch stops current station before starting next |  |
| `test_app.py::RadioServiceTests::test_rename_and_delete_manage_metadata_and_audio` | `app.test.ts` | rename and delete manage metadata and audio |  |
| `test_app.py::RadioServiceTests::test_delete_active_station_stops_before_removal` | `app.test.ts` | delete active station stops before removal |  |
| `test_app.py::RadioServiceTests::test_query_errors_preserve_candidates` | `app.test.ts` | query errors preserve candidates |  |
| `test_app.py::RadioServiceTests::test_playback_controls_delegate_to_player` | `app.test.ts` | playback controls delegate to player |  |
| `test_app.py::RadioServiceTests::test_play_records_when_the_station_last_played` | `app.test.ts` | play records when the station last played |  |
| `test_app.py::RadioServiceTests::test_a_failed_start_leaves_the_play_history_untouched` | `app.test.ts` | a failed start leaves the play history untouched |  |
| `test_app.py::RadioServiceTests::test_replaying_moves_the_timestamp_forward_without_touching_updated_at` | `app.test.ts` | replaying moves the timestamp forward without touching updated_at |  |
| `test_app.py::RadioServiceTests::test_rename_does_not_disturb_the_play_history` | `app.test.ts` | rename does not disturb the play history |  |
| `test_app.py::RadioServiceTests::test_search_returns_every_match_without_playing` | `app.test.ts` | search returns every match without playing |  |
| `test_cli.py::CliTests::test_agent_help_is_read_only_and_documents_automation_contract` | `cli.test.ts` | agent help is read only and documents automation contract | Also byte-compared to the Python golden file in help.test.ts (ISC-8). |
| `test_cli.py::CliTests::test_human_help_is_read_only_and_advertises_agent_help` | `cli.test.ts` | human help is read only and advertises agent help | Also byte-compared to the Python golden file in help.test.ts (ISC-9). |
| `test_cli.py::CliTests::test_version_is_read_only` | `cli.test.ts` | version is read only | Asserts the VERSION constant (0.3.0), not 0.2.0. |
| `test_cli.py::CliTests::test_list_plain_prints_one_station_name_per_line` | `cli.test.ts` | list plain prints one station name per line |  |
| `test_cli.py::CliTests::test_list_json_is_one_versioned_document` | `cli.test.ts` | list json is one versioned document |  |
| `test_cli.py::CliTests::test_shorthand_query_starts_station_without_picker` | `cli.test.ts` | shorthand query starts station without picker |  |
| `test_cli.py::CliTests::test_global_noninteractive_flag_can_precede_shorthand_query` | `cli.test.ts` | global noninteractive flag can precede shorthand query |  |
| `test_cli.py::CliTests::test_ambiguous_noninteractive_query_prints_candidates` | `cli.test.ts` | ambiguous noninteractive query prints candidates |  |
| `test_cli.py::CliTests::test_add_requires_values_without_interaction` | `cli.test.ts` | add requires values without interaction |  |
| `test_cli.py::CliTests::test_add_with_values_is_noninteractive` | `cli.test.ts` | add with values is noninteractive |  |
| `test_cli.py::CliTests::test_delete_requires_yes_without_interaction` | `cli.test.ts` | delete requires yes without interaction |  |
| `test_cli.py::CliTests::test_delete_yes_and_rename_are_scriptable` | `cli.test.ts` | delete yes and rename are scriptable |  |
| `test_cli.py::CliTests::test_status_json_matches_agent_schema` | `cli.test.ts` | status json matches agent schema | Asserts the literal JSON document, not a round trip through the serializer under test. |
| `test_cli.py::CliTests::test_typed_errors_map_to_stable_exit_status` | `cli.test.ts` | typed errors map to stable exit status |  |
| `test_cli.py::CliTests::test_no_arguments_in_tty_opens_main_picker` | `cli.test.ts` | no arguments in tty opens main picker |  |
| `test_cli.py::CliTests::test_no_interactive_never_constructs_picker` | `cli.test.ts` | no interactive never constructs picker |  |
| `test_cli.py::CliTests::test_interactive_ambiguous_play_uses_narrowed_picker` | `cli.test.ts` | interactive ambiguous play uses narrowed picker |  |
| `test_cli.py::CliTests::test_interactive_add_prompts_for_missing_values` | `cli.test.ts` | interactive add prompts for missing values |  |
| `test_cli.py::CliTests::test_interactive_delete_can_confirm_without_yes_flag` | `cli.test.ts` | interactive delete can confirm without yes flag |  |
| `test_cli.py::CliTests::test_new_commands_are_not_mistaken_for_station_queries` | `cli.test.ts` | new commands are not mistaken for station queries |  |
| `test_cli.py::CliTests::test_search_prints_matches_without_playing` | `cli.test.ts` | search prints matches without playing |  |
| `test_cli.py::CliTests::test_search_json_is_one_versioned_document` | `cli.test.ts` | search json is one versioned document |  |
| `test_cli.py::CliTests::test_search_with_no_match_succeeds_quietly` | `cli.test.ts` | search with no match succeeds quietly |  |
| `test_cli.py::CliTests::test_search_exact_is_forwarded` | `cli.test.ts` | search exact is forwarded |  |
| `test_cli.py::CliTests::test_restart_reports_playback_state` | `cli.test.ts` | restart reports playback state |  |
| `test_cli.py::CliTests::test_restart_on_a_live_station_fails_with_a_playback_status` | `cli.test.ts` | restart on a live station fails with a playback status |  |
| `test_cli.py::CliTests::test_agent_help_documents_the_new_commands` | `cli.test.ts` | agent help documents the new commands |  |
| `test_matching.py::MatchingTests::test_exact_case_insensitive_match_wins` | `matching.test.ts` | exact case insensitive match wins |  |
| `test_matching.py::MatchingTests::test_partial_query_preserves_all_candidates` | `matching.test.ts` | partial query preserves all candidates |  |
| `test_matching.py::MatchingTests::test_all_query_tokens_must_match` | `matching.test.ts` | all query tokens must match |  |
| `test_matching.py::MatchingTests::test_minor_typo_matches` | `matching.test.ts` | minor typo matches |  |
| `test_matching.py::MatchingTests::test_exact_mode_does_not_fall_back` | `matching.test.ts` | exact mode does not fall back |  |
| `test_matching.py::MatchingTests::test_blank_or_unrelated_query_returns_no_candidates` | `matching.test.ts` | blank or unrelated query returns no candidates |  |
| `test_ordering.py::OrderingTests::test_most_recently_played_comes_first` | `ordering.test.ts` | most recently played comes first |  |
| `test_ordering.py::OrderingTests::test_never_played_sink_below_played_and_sort_alphabetically` | `ordering.test.ts` | never played sink below played and sort alphabetically |  |
| `test_ordering.py::OrderingTests::test_controlled_station_floats_to_the_top` | `ordering.test.ts` | controlled station floats to the top |  |
| `test_ordering.py::OrderingTests::test_a_never_played_station_can_still_be_the_controlled_one` | `ordering.test.ts` | a never played station can still be the controlled one |  |
| `test_ordering.py::OrderingTests::test_equal_timestamps_fall_back_to_name_order` | `ordering.test.ts` | equal timestamps fall back to name order |  |
| `test_ordering.py::OrderingTests::test_empty_library_orders_to_nothing` | `ordering.test.ts` | empty library orders to nothing |  |
| `test_ordering.py::OrderingTests::test_ordering_does_not_mutate_the_input` | `ordering.test.ts` | ordering does not mutate the input |  |
| `test_picker.py::FzfPickerTests::test_picker_uses_fzf_without_a_shell_and_returns_opaque_item` | `picker.test.ts` | picker uses fzf without a shell and returns opaque item | The runner seam takes (command, input). There is no `shell` option to assert absent: the process layer only ever calls spawn with an argument array. |
| `test_picker.py::FzfPickerTests::test_picker_escape_returns_none` | `picker.test.ts` | picker escape returns null |  |
| `test_picker.py::FzfPickerTests::test_header_reaches_fzf_only_when_supplied` | `picker.test.ts` | header reaches fzf only when supplied |  |
| `test_picker.py::FzfPickerTests::test_expect_keys_are_requested_and_a_plain_selection_still_parses` | `picker.test.ts` | ISC-24: the fzf command line asks for exactly those keys and the 0.2.0 layout flags |  |
| `test_picker.py::FzfPickerTests::test_accelerator_press_reports_the_key_alongside_the_row` | `picker.test.ts` | accelerator press reports the key alongside the row |  |
| `test_picker.py::FzfPickerTests::test_accelerator_press_with_no_matching_row_still_reports_the_key` | `picker.test.ts` | accelerator press with no matching row still reports the key |  |
| `test_picker.py::FzfPickerTests::test_accelerator_survives_the_no_match_exit_code` | `picker.test.ts` | accelerator survives the no match exit code |  |
| `test_picker.py::FzfPickerTests::test_no_match_without_an_accelerator_is_still_a_cancel` | `picker.test.ts` | no match without an accelerator is still a cancel |  |
| `test_picker.py::FzfPickerTests::test_escape_is_a_cancel_even_with_accelerators_armed` | `picker.test.ts` | escape is a cancel even with accelerators armed |  |
| `test_picker.py::FzfPickerTests::test_an_unexpected_first_line_is_not_mistaken_for_a_key` | `picker.test.ts` | an unexpected first line is not mistaken for a key |  |
| `test_picker.py::FzfPickerTests::test_empty_selection_without_expect_is_a_failure` | `picker.test.ts` | empty selection without expect is a failure | Python asserted any Exception; TS asserts DependencyError, the type it actually throws. |
| `test_picker.py::MenuShapeTests::test_playback_controls_replace_the_standalone_stop_item` | `picker.test.ts` | playback controls replace the standalone stop item |  |
| `test_picker.py::MenuShapeTests::test_stopped_menu_has_no_playback_controls` | `picker.test.ts` | stopped menu has no playback controls |  |
| `test_picker.py::MenuShapeTests::test_empty_library_offers_only_add_and_quit` | `picker.test.ts` | empty library offers only add and quit |  |
| `test_picker.py::MenuShapeTests::test_playing_downloaded_station_can_pause_and_start_over` | `picker.test.ts` | playing downloaded station can pause and start over |  |
| `test_picker.py::MenuShapeTests::test_paused_downloaded_station_offers_resume` | `picker.test.ts` | paused downloaded station offers resume |  |
| `test_picker.py::MenuShapeTests::test_live_station_is_never_offered_start_over` | `picker.test.ts` | live station is never offered start over |  |
| `test_picker.py::MenuShapeTests::test_header_advertises_search_always_and_accelerators_when_playing` | `picker.test.ts` | header advertises search always and accelerators when playing |  |
| `test_picker.py::SessionTests::test_session_returns_to_the_menu_after_each_action_until_quit` | `picker.test.ts` | session returns to the menu after each action until quit |  |
| `test_picker.py::SessionTests::test_escape_ends_the_session` | `picker.test.ts` | escape ends the session |  |
| `test_picker.py::SessionTests::test_selecting_a_station_plays_it_by_exact_name` | `picker.test.ts` | selecting a station plays it by exact name |  |
| `test_picker.py::SessionTests::test_first_run_explains_library_once_and_offers_add` | `picker.test.ts` | first run explains library once and offers add |  |
| `test_picker.py::SessionTests::test_rename_and_delete_actions_use_a_station_picker` | `picker.test.ts` | rename and delete actions use a station picker |  |
| `test_picker.py::SessionTests::test_duplicate_add_can_play_existing_station_without_downloading` | `picker.test.ts` | duplicate add can play existing station without downloading |  |
| `test_picker.py::SessionTests::test_failed_action_reports_and_returns_to_the_menu` | `picker.test.ts` | failed action reports and returns to the menu |  |
| `test_picker.py::SessionTests::test_playback_submenu_pauses_the_active_station` | `picker.test.ts` | playback submenu pauses the active station |  |
| `test_picker.py::SessionTests::test_playback_submenu_back_changes_nothing` | `picker.test.ts` | playback submenu back changes nothing |  |
| `test_picker.py::SessionTests::test_accelerator_toggles_pause_then_resume` | `picker.test.ts` | accelerator toggles pause then resume |  |
| `test_picker.py::SessionTests::test_accelerators_are_offered_only_while_something_plays` | `picker.test.ts` | accelerators are offered only while something plays |  |
| `test_picker.py::SessionTests::test_stop_accelerator_stops_and_the_menu_drops_playback_controls` | `picker.test.ts` | stop accelerator stops and the menu drops playback controls |  |
| `test_picker.py::SessionTests::test_start_over_accelerator_on_a_live_station_reports_and_continues` | `picker.test.ts` | start over accelerator on a live station reports and continues |  |
| `test_picker.py::SessionTests::test_menu_puts_the_playing_station_first_then_recent_plays` | `picker.test.ts` | menu puts the playing station first then recent plays |  |
| `test_picker.py::SessionTests::test_select_station_preserves_station_identity` | `picker.test.ts` | select station preserves station identity |  |
| `test_picker.py::SessionTests::test_select_station_cancel_returns_none` | `picker.test.ts` | select station cancel returns null |  |
| `test_player.py::MpvClientTests::test_command_matches_reply_by_request_id_while_ignoring_events` | `player.test.ts` | command matches reply by request id while ignoring events | Real unix socket server replaces the patched socket object; same three reply lines, same request payload assertion. |
| `test_player.py::PlayerControllerTests::test_local_command_loops_resumes_and_uses_private_paths` | `player.test.ts` | local command loops resumes and uses private paths |  |
| `test_player.py::PlayerControllerTests::test_live_command_uses_audio_only_ytdl_without_looping` | `player.test.ts` | live command uses audio only ytdl without looping |  |
| `test_player.py::PlayerControllerTests::test_start_detaches_and_ipc_controls_playback` | `player.test.ts` | start detaches and ipc controls playback | Spawn options are `detached: true` and `stdio[0] = "ignore"` plus `unref()`; Python asserted `start_new_session`, `close_fds`, `stdin=DEVNULL`, which are Python-only knobs. |
| `test_player.py::PlayerControllerTests::test_restart_seeks_to_the_start_and_resumes` | `player.test.ts` | restart seeks to the start and resumes |  |
| `test_player.py::PlayerControllerTests::test_restart_refuses_a_live_station_without_touching_the_player` | `player.test.ts` | restart refuses a live station without touching the player |  |
| `test_player.py::PlayerControllerTests::test_restart_without_an_active_player_is_not_found` | `player.test.ts` | restart without an active player is not found |  |
| `test_player.py::PlayerControllerTests::test_stop_is_idempotent` | `player.test.ts` | stop is idempotent |  |
| `test_player.py::PlayerControllerTests::test_stop_does_not_wait_for_stale_socket_after_process_exits` | `player.test.ts` | stop does not wait for stale socket after process exits | An injected process probe and a counted sleep stand in for the patched `time.monotonic`/`time.sleep`. |
| `test_player.py::PlayerControllerTests::test_status_cleans_stale_runtime_state_and_socket` | `player.test.ts` | status cleans stale runtime state and socket |  |
| `test_player.py::PlayerControllerTests::test_missing_executable_names_homebrew_formula` | `player.test.ts` | missing executable names homebrew formula |  |
| `test_player.py::PlayerControllerTests::test_failed_start_does_not_retain_runtime_state` | `player.test.ts` | failed start does not retain runtime state | A fake process with exit code 2 replaces `FakeProcess(returncode=2)`. |
| `test_storage.py::StorageTests::test_missing_registry_lists_no_stations_without_creating_directories` | `storage.test.ts` | missing registry lists no stations without creating directories |  |
| `test_storage.py::StorageTests::test_registry_round_trip_uses_versioned_schema` | `storage.test.ts` | registry round trip uses versioned schema |  |
| `test_storage.py::StorageTests::test_duplicate_youtube_id_is_rejected` | `storage.test.ts` | duplicate youtube id is rejected |  |
| `test_storage.py::StorageTests::test_names_are_unique_after_casefold_and_trim` | `storage.test.ts` | names are unique after casefold and trim |  |
| `test_storage.py::StorageTests::test_replace_preserves_position_and_delete_returns_station` | `storage.test.ts` | replace preserves position and delete returns station |  |
| `test_storage.py::StorageTests::test_version_one_registry_reads_back_with_no_play_history` | `storage.test.ts` | version one registry reads back with no play history |  |
| `test_storage.py::StorageTests::test_the_next_mutation_rewrites_a_version_one_registry_as_version_two` | `storage.test.ts` | ISC-12: the next mutation rewrites a version one registry as version two |  |
| `test_storage.py::StorageTests::test_a_played_station_survives_a_registry_round_trip` | `storage.test.ts` | a played station survives a registry round trip |  |
| `test_storage.py::StorageTests::test_unknown_schema_is_rejected` | `storage.test.ts` | unknown schema is rejected |  |
| `test_storage.py::StorageTests::test_audio_path_rejects_parent_traversal_and_nested_names` | `storage.test.ts` | audio path rejects parent traversal and nested names |  |
| `test_storage.py::StorageTests::test_operation_lock_is_reentrant_for_sequential_callers` | `storage.test.ts` | operation lock creates its lock file while held | The lock file is now removed on release, so the test checks it exists while held and is gone after. Reentrancy itself is covered in lock.test.ts ("nested calls reuse the lock"). |
| `test_storage.py::StorageTests::test_store_mutation_can_run_inside_operation_lock` | `storage.test.ts` | a store mutation can run inside the operation lock without deadlocking | Awaited under a timeout instead of a worker thread; same deadlock check. |
| `test_storage.py::RuntimeStoreTests::test_runtime_state_round_trip_and_clear` | `storage.test.ts` | runtime state round trip and clear |  |
| `test_storage.py::StationValidationTests::test_station_name_rejects_empty_and_control_characters` | `storage.test.ts` | station name rejects empty and control characters |  |
| `test_storage.py::StationValidationTests::test_live_station_has_no_audio_filename` | `storage.test.ts` | live station has no audio filename |  |
| `test_youtube.py::YouTubeClientTests::test_inspect_canonicalizes_short_url_with_tracking` | `youtube.test.ts` | inspect canonicalizes short url with tracking |  |
| `test_youtube.py::YouTubeClientTests::test_inspect_preserves_supported_live_states` | `youtube.test.ts` | inspect preserves supported live states |  |
| `test_youtube.py::YouTubeClientTests::test_inspect_rejects_non_youtube_extractor` | `youtube.test.ts` | inspect rejects non youtube extractor |  |
| `test_youtube.py::YouTubeClientTests::test_inspect_rejects_invalid_id_and_unknown_live_status` | `youtube.test.ts` | inspect rejects invalid id and unknown live status |  |
| `test_youtube.py::YouTubeClientTests::test_failed_yt_dlp_surfaces_concise_stderr` | `youtube.test.ts` | failed yt-dlp surfaces concise stderr |  |
| `test_youtube.py::YouTubeClientTests::test_missing_executable_names_homebrew_formula` | `youtube.test.ts` | missing executable names homebrew formula |  |
| `test_youtube.py::YouTubeClientTests::test_download_keeps_original_extension_without_transcoding` | `youtube.test.ts` | download keeps original extension without transcoding |  |
| `test_youtube.py::YouTubeClientTests::test_download_retries_403_with_token_free_embedded_client` | `youtube.test.ts` | download retries 403 with token free embedded client |  |
| `test_youtube.py::YouTubeClientTests::test_download_does_not_retry_non_403_failures` | `youtube.test.ts` | download does not retry non 403 failures |  |
| `test_youtube.py::YouTubeClientTests::test_download_rejects_reported_path_outside_audio_directory` | `youtube.test.ts` | download rejects reported path outside audio directory |  |

## Tests with no Python original

These are new in 0.3.0. Each of the three F2 defect fixes has tests that fail against the old logic (checked by temporarily reverting the fix).

| Area | TS file | What it proves |
|---|---|---|
| F2-1 Unicode matching (ISC-15) | `matching.test.ts` | `--exact` on a kana-only name, a CJK word, an unaccented query against an accented name, Cyrillic, NFC vs NFD spellings, a symbols-only name found by the exact tier before the empty-query bailout |
| F2-2 downloads outside the lock (ISC-16) | `app.test.ts` | rename, delete and a second add complete while a download is gated; the same for play recovering missing audio; two adds of one video give one winner, one DuplicateStationError, and the winner's shared audio file survives; a lost race with distinct filenames deletes only the loser's file; a name collision after download removes the download; delete during a play download ends in not-found with no orphan |
| F2-2 end to end (ISC-14, ISC-16) | `e2e.test.ts` | the built `dist/cli.js` under Node with a fake yt-dlp: six concurrent adds all land; a `rename` returns while another process is mid-download; two processes adding the same video exit 0 and 6 |
| F2-3 stop escalation (ISC-17, ISC-23) | `player.test.ts` | SIGTERM then SIGKILL, never before the stop timeout; a real child that ignores SIGTERM is killed with SIGKILL; stopped is reported only after the process is gone; a survivor of SIGKILL is an error that keeps the runtime state |
| Cross-process lock (ISC-14, ISC-22) | `lock.test.ts` | real child processes: concurrent store adds, a racy counter that only mutual exclusion keeps right, a lock held by a SIGKILLed process recovered well under 10 s, a lock held by a live process not stolen, age-based and garbage-lock reclaim, reentrancy |
| Schema compatibility (ISC-12, ISC-21) | `storage.test.ts` | schema 1 rewritten as schema 2 on the next change; a Python-written schema 2 registry is byte-identical after a no-op replace and a no-op rename; non-ASCII names stay unescaped; file mode 0600 |
| Runtime file compatibility (ISC-13) | `player.test.ts` | same keys, key order, types and bytes as the Python-written `current.json` fixture; a Python-written file is read and stopped by the TS controller |
| Golden output parity (ISC-8, ISC-9, ISC-11) | `help.test.ts, parity.test.ts` | `--agent-help`, `--help`, every subcommand `--help`, and 25 list/search/status cases are byte-identical to files generated by running the Python 0.2.0 CLI (see fixtures/README.md) |
| Argument parsing | `cli.test.ts` | a clone of argparse behavior: prefixes, `--name=value`, `--`, "unrecognized arguments", usage text on stderr, exit 2 |
| mpv IPC and yt-dlp seam | `player.test.ts, youtube.test.ts` | rejected command, missing socket, silent player, hang-up; a hostile URL never reaches a shell; a file reported for the wrong video id is rejected |
| fzf picker bindings (ISC-24) | `picker.test.ts` | ctrl-o, ctrl-r, ctrl-s constants, the exact fzf argument list, and each key bound to its action in a session |

## Deliberate behavior changes from 0.2.0

- Matching is Unicode-aware (F2-1). Names and queries are case-folded, NFKD-decomposed with combining marks stripped, and tokenized on letters and numbers in any script. A name that is only symbols can still be found by its exact name. Station names compare under NFC, so a precomposed and a decomposed spelling are the same name.
- `add` and `play` talk to yt-dlp outside the registry lock (F2-2). After a download they re-check for a duplicate under the lock and delete the downloaded file only if no saved station refers to it.
- `stop` escalates quit, SIGTERM, SIGKILL and reports stopped only once the player process is gone (F2-3). If it survives SIGKILL the command fails with exit 5 and keeps the runtime state so a later `stop` can retry.
- The lock file is `registry.lock` in the cache directory, held through a PID-and-token file rather than `flock`. A lock whose process died is reclaimed at once; one older than two minutes is reclaimed regardless.
- Ctrl-C at a prompt prints `Cancelled.` and exits 0. Inside the interactive menu 0.2.0 returned to the menu on Ctrl-C; the port ends the session.
- macOS only. Any other platform exits 5 with a one-line error.
