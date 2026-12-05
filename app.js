/**
 * 実験室 空調・換気・陰陽圧シミュレーター
 * 静的Web構成（ビルド不要・ブラウザ保存機能不使用）
 */
(function () {
  "use strict";

  /* ========================================================================
   * 定数定義（しきい値・サイズ別風量・入力範囲）
   * ======================================================================== */

  /**
   * 過剰な圧力リスクを判定するためのしきい値定数
   * 指標: |実オフセット (m³/h)| ÷ 部屋体積 (m³) [単位: (m³/h)/m³]
   * 部屋の体積に対して給排気の差が10倍（換気回数換算で10回/h相当）以上になった場合、
   * 過剰な圧力が掛かっている可能性があるとして黄色の注意喚起を表示します。
   * ※運用基準に合わせてこの定数を変更するだけで判定基準を調整できます。
   */
  const EXCESS_PRESSURE_RATIO_THRESHOLD = 10;

  /** 状態判定で浮動小数点の微小誤差を無視するための許容値 */
  const EPSILON = 1e-6;

  /** ドラフトチャンバーサイズ別の風量定義（m³/h） */
  const HOOD_SIZE_CONFIG = {
    small: { label: "小", minFlow: 200, maxFlow: 800 },
    medium: { label: "中", minFlow: 300, maxFlow: 1100 },
    large: { label: "大", minFlow: 400, maxFlow: 1500 },
  };

  /** 入力項目の許容範囲定義 */
  const INPUT_RULES = {
    area: { label: "床面積", min: 1, max: 100, unit: "m²" },
    height: { label: "天井高", min: 2, max: 10, unit: "m" },
    ach: { label: "設定換気回数", min: 1, max: 30, unit: "回/h" },
    offset: { label: "陰陽圧オフセット", min: 0, max: 2000, unit: "m³/h" },
    sashOpening: { label: "ドラフトチャンバー前面開度", min: 0, max: 100, unit: "%" },
  };

  /** 風量に応じた矢印の本数しきい値（m³/h） */
  const ARROW_FLOW_THRESHOLDS = {
    twoArrowsMin: 500,
    threeArrowsMin: 1000,
  };

  /** 初期パラメータ */
  const INITIAL_ROOM_PARAMS = {
    area: 20,
    height: 3,
    ach: 6,
    polarity: "negative",
    offset: 100,
    hoodSize: "small",
  };

  const INITIAL_SASH_OPENING = 25;

  /* ========================================================================
   * アプリケーション内部状態
   * ※ confirmedRoomParams は「部屋情報の再設定」ボタン押下かつ検証成功時のみ更新
   * ======================================================================== */
  let confirmedRoomParams = { ...INITIAL_ROOM_PARAMS };
  let sashOpeningPercent = INITIAL_SASH_OPENING;

  /* ========================================================================
   * DOM参照の取得
   * ======================================================================== */
  const dom = {
    // エリア1：図示・状態・スライダー
    pressureStatusBadge: document.getElementById("pressure-status-badge"),
    pressureStatusLabel: document.getElementById("pressure-status-label"),
    pressureDescription: document.getElementById("pressure-description"),
    excessPressureWarning: document.getElementById("excess-pressure-warning"),
    excessPressureDetail: document.getElementById("excess-pressure-detail"),
    ventilationOverNotice: document.getElementById("ventilation-over-notice"),
    ventilationOverDetail: document.getElementById("ventilation-over-detail"),

    roomDiagram: document.getElementById("room-diagram"),
    svgRoomMeta: document.getElementById("svg-room-meta"),
    svgSupplyBadge: document.getElementById("svg-supply-badge"),
    svgDraftBadge: document.getElementById("svg-draft-badge"),
    svgOtherBadge: document.getElementById("svg-other-badge"),
    svgSashGlass: document.getElementById("svg-sash-glass"),
    svgSashBar: document.getElementById("svg-sash-bar"),
    svgSashLabel: document.getElementById("svg-sash-label"),
    svgBalanceSupply: document.getElementById("svg-balance-supply"),
    svgBalanceExhaust: document.getElementById("svg-balance-exhaust"),
    arrowsSupply: document.getElementById("arrows-supply"),
    arrowsDraft: document.getElementById("arrows-draft"),
    arrowsOther: document.getElementById("arrows-other"),

    sashSlider: document.getElementById("sash-opening-slider"),
    sashValue: document.getElementById("sash-opening-value"),

    // エリア2：フォーム・エラー・算出値
    pendingChangesBadge: document.getElementById("pending-changes-badge"),
    roomForm: document.getElementById("room-settings-form"),
    formErrorBox: document.getElementById("form-error-box"),
    formErrorList: document.getElementById("form-error-list"),

    inputArea: document.getElementById("input-area"),
    inputHeight: document.getElementById("input-height"),
    inputAch: document.getElementById("input-ach"),
    inputOffset: document.getElementById("input-offset"),
    inputHoodSize: document.getElementById("input-hood-size"),
    polarityInputs: Array.from(document.querySelectorAll('input[name="polarity"]')),
    selectedSizeFlowRange: document.getElementById("selected-size-flow-range"),

    confirmedSummaryText: document.getElementById("confirmed-summary-text"),
    metricVolume: document.getElementById("metric-volume"),
    metricReqExhaust: document.getElementById("metric-req-exhaust"),
    metricDraftExhaust: document.getElementById("metric-draft-exhaust"),
    metricOtherExhaust: document.getElementById("metric-other-exhaust"),
    metricTotalExhaust: document.getElementById("metric-total-exhaust"),
    metricSupply: document.getElementById("metric-supply"),
    metricActualAch: document.getElementById("metric-actual-ach"),
    metricActualOffset: document.getElementById("metric-actual-offset"),
    metricPressureRatio: document.getElementById("metric-pressure-ratio"),
    metricPressureRatioItem: document.getElementById("metric-pressure-ratio").closest(".metric-item"),
    noteSupplyFormula: document.getElementById("note-supply-formula"),
  };

  /* ========================================================================
   * 数値整形ヘルパー
   * ======================================================================== */

  /**
   * 整数なら整数、端数がある場合のみ指定桁数でフォーマットする
   * @param {number} value
   * @param {number} maxDecimals
   * @returns {string}
   */
  function formatCompactNumber(value, maxDecimals = 1) {
    const rounded = Number(value.toFixed(maxDecimals));
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(maxDecimals);
  }

  /**
   * 符号付き数値フォーマット（+ / -）
   * @param {number} value
   * @param {number} maxDecimals
   * @returns {string}
   */
  function formatSignedNumber(value, maxDecimals = 1) {
    const rounded = Number(value.toFixed(maxDecimals));
    if (Math.abs(rounded) < EPSILON) {
      return "0";
    }
    const text = Number.isInteger(rounded)
      ? String(Math.abs(rounded))
      : Math.abs(rounded).toFixed(maxDecimals);
    return rounded > 0 ? `+${text}` : `-${text}`;
  }

  /* ========================================================================
   * 計算ロジック（確定済みの内部パラメータのみを使用）
   * ======================================================================== */

  /**
   * 確定済み部屋パラメータと前面開度からすべての風量・圧力指標を算出する
   * @param {object} roomParams
   * @param {number} openingPercent
   * @returns {object}
   */
  function calculateSimulation(roomParams, openingPercent) {
    const volume = roomParams.area * roomParams.height;
    const hoodSpec = HOOD_SIZE_CONFIG[roomParams.hoodSize];
    const openingRatio = openingPercent / 100;

    // ドラフトチャンバー排気量（線形補間）
    const draftExhaust =
      hoodSpec.minFlow + (hoodSpec.maxFlow - hoodSpec.minFlow) * openingRatio;

    // 必要換気量（基準総排気量）
    const requiredExhaust = volume * roomParams.ach;

    // その他排気量（0未満にならないよう下限固定）
    const otherExhaust = Math.max(0, requiredExhaust - draftExhaust);

    // 実総排気量（ドラフト排気＋その他排気）
    const totalExhaust = draftExhaust + otherExhaust;
    const isDraftExceedingRequired = draftExhaust > requiredExhaust + EPSILON;

    // 実換気回数（回/h）
    const actualAch = totalExhaust / volume;

    // 目標給気量（陰圧／陽圧の向きに応じて算出、下限0固定）
    const rawSupply =
      roomParams.polarity === "negative"
        ? totalExhaust - roomParams.offset
        : totalExhaust + roomParams.offset;
    const supplyFlow = Math.max(0, rawSupply);
    const isSupplyClipped = rawSupply < -EPSILON;

    // 実際のオフセット（給気量 - 総排気量：陽圧が正、陰圧が負）
    const actualOffset = supplyFlow - totalExhaust;

    // 圧力状態の分類
    let pressureState = "neutral";
    if (actualOffset < -EPSILON) {
      pressureState = "negative";
    } else if (actualOffset > EPSILON) {
      pressureState = "positive";
    }

    // 過剰圧力リスク指標（実オフセット ÷ 部屋体積）
    const pressureRatio = actualOffset / volume;
    const absPressureRatio = Math.abs(pressureRatio);
    const isExcessPressure = absPressureRatio >= EXCESS_PRESSURE_RATIO_THRESHOLD - EPSILON;

    return {
      volume,
      hoodSpec,
      openingPercent,
      draftExhaust,
      requiredExhaust,
      otherExhaust,
      totalExhaust,
      isDraftExceedingRequired,
      actualAch,
      rawSupply,
      supplyFlow,
      isSupplyClipped,
      actualOffset,
      pressureState,
      pressureRatio,
      absPressureRatio,
      isExcessPressure,
    };
  }

  /* ========================================================================
   * 入力検証ロジック
   * ======================================================================== */

  /**
   * フォームから生の入力値を読み取り検証する
   * @returns {{ valid: boolean, errors: Array<{ fieldKey: string, message: string }>, params?: object }}
   */
  function validateRoomFormInputs() {
    const errors = [];
    const parsed = {};

    const numericFields = [
      { key: "area", inputEl: dom.inputArea },
      { key: "height", inputEl: dom.inputHeight },
      { key: "ach", inputEl: dom.inputAch },
      { key: "offset", inputEl: dom.inputOffset },
    ];

    for (const field of numericFields) {
      const rule = INPUT_RULES[field.key];
      const rawText = field.inputEl.value.trim();

      if (rawText === "") {
        errors.push({
          fieldKey: field.key,
          message: `${rule.label}が未入力です（${rule.min}〜${rule.max} ${rule.unit}の範囲で入力してください）。`,
        });
        continue;
      }

      const num = Number(rawText);
      if (!Number.isFinite(num)) {
        errors.push({
          fieldKey: field.key,
          message: `${rule.label}には有効な数値を入力してください。`,
        });
        continue;
      }

      if (num < rule.min || num > rule.max) {
        errors.push({
          fieldKey: field.key,
          message: `${rule.label}は ${rule.min}〜${rule.max} ${rule.unit}の範囲で入力してください（現在の入力値: ${rawText}）。`,
        });
        continue;
      }

      parsed[field.key] = num;
    }

    const selectedPolarity = dom.polarityInputs.find((radio) => radio.checked)?.value;
    if (selectedPolarity !== "negative" && selectedPolarity !== "positive") {
      errors.push({
        fieldKey: "polarity",
        message: "陰陽圧の向きを選択してください。",
      });
    } else {
      parsed.polarity = selectedPolarity;
    }

    const selectedSize = dom.inputHoodSize.value;
    if (!Object.prototype.hasOwnProperty.call(HOOD_SIZE_CONFIG, selectedSize)) {
      errors.push({
        fieldKey: "hoodSize",
        message: "ドラフトチャンバーサイズを選択してください。",
      });
    } else {
      parsed.hoodSize = selectedSize;
    }

    if (errors.length > 0) {
      return { valid: false, errors };
    }

    return { valid: true, errors: [], params: parsed };
  }

  /**
   * エラー表示・入力枠ハイライトの更新
   * @param {Array<{ fieldKey: string, message: string }>} errors
   */
  function renderValidationErrors(errors) {
    const fieldWrapMap = {
      area: dom.inputArea.closest(".input-with-unit"),
      height: dom.inputHeight.closest(".input-with-unit"),
      ach: dom.inputAch.closest(".input-with-unit"),
      offset: dom.inputOffset.closest(".input-with-unit"),
      hoodSize: dom.inputHoodSize,
    };

    // 既存エラー表示をリセット
    Object.values(fieldWrapMap).forEach((el) => {
      if (el) el.classList.remove("has-error");
    });
    dom.formErrorList.innerHTML = "";

    if (errors.length === 0) {
      dom.formErrorBox.hidden = true;
      return;
    }

    errors.forEach((err) => {
      const targetEl = fieldWrapMap[err.fieldKey];
      if (targetEl) {
        targetEl.classList.add("has-error");
      }
      const li = document.createElement("li");
      li.textContent = err.message;
      dom.formErrorList.appendChild(li);
    });

    dom.formErrorBox.hidden = false;
  }

  /**
   * フォーム上に確定済み値との差分（未確定変更）があるかを判定してバッジ表示を更新する
   */
  function updatePendingChangesIndicator() {
    const selectedPolarity = dom.polarityInputs.find((radio) => radio.checked)?.value;
    const isChanged =
      Number(dom.inputArea.value.trim()) !== confirmedRoomParams.area ||
      dom.inputArea.value.trim() === "" ||
      Number(dom.inputHeight.value.trim()) !== confirmedRoomParams.height ||
      dom.inputHeight.value.trim() === "" ||
      Number(dom.inputAch.value.trim()) !== confirmedRoomParams.ach ||
      dom.inputAch.value.trim() === "" ||
      Number(dom.inputOffset.value.trim()) !== confirmedRoomParams.offset ||
      dom.inputOffset.value.trim() === "" ||
      selectedPolarity !== confirmedRoomParams.polarity ||
      dom.inputHoodSize.value !== confirmedRoomParams.hoodSize;

    dom.pendingChangesBadge.hidden = !isChanged;
  }

  /**
   * プルダウンで選択中サイズの最小・最大風量プレビューを更新する
   */
  function updateSelectedSizePreview() {
    const sizeKey = dom.inputHoodSize.value;
    const spec = HOOD_SIZE_CONFIG[sizeKey] || HOOD_SIZE_CONFIG.small;
    dom.selectedSizeFlowRange.innerHTML = `選択中サイズ（${spec.label}）の風量範囲：最小 <strong>${spec.minFlow} m³/h</strong> 〜 最大 <strong>${spec.maxFlow} m³/h</strong>`;
  }

  /* ========================================================================
   * SVG図示・矢印描画ロジック
   * ======================================================================== */

  /**
   * 風量に応じた矢印本数を返す（0 m³/hは0、それ以外は1〜3本）
   * @param {number} flow
   * @returns {number}
   */
  function getArrowCountForFlow(flow) {
    if (flow <= EPSILON) {
      return 0;
    }
    if (flow < ARROW_FLOW_THRESHOLDS.twoArrowsMin) {
      return 1;
    }
    if (flow < ARROW_FLOW_THRESHOLDS.threeArrowsMin) {
      return 2;
    }
    return 3;
  }

  /**
   * 指定したSVGコンテナに風量に応じた矢印（0〜3本）を描画する
   * @param {SVGGElement} container
   * @param {object} options
   */
  function renderFlowArrows(container, { flow, centerX, startY, endY, color, markerId, labelY }) {
    container.innerHTML = "";
    const count = getArrowCountForFlow(flow);
    const ns = "http://www.w3.org/2000/svg";

    if (count === 0) {
      // 0 m³/h時は停止の破線と文字を表示
      const line = document.createElementNS(ns, "line");
      line.setAttribute("x1", String(centerX));
      line.setAttribute("y1", String(startY));
      line.setAttribute("x2", String(centerX));
      line.setAttribute("y2", String(endY));
      line.setAttribute("stroke", "#94a3b8");
      line.setAttribute("stroke-width", "2");
      line.setAttribute("stroke-dasharray", "4 4");
      container.appendChild(line);

      const text = document.createElementNS(ns, "text");
      text.setAttribute("x", String(centerX));
      text.setAttribute("y", String(labelY));
      text.setAttribute("text-anchor", "middle");
      text.setAttribute("class", "svg-stopped-label");
      text.textContent = "停止";
      container.appendChild(text);
      return;
    }

    // 1〜3本の水平オフセット配置
    const offsetsByCount = {
      1: [0],
      2: [-9, 9],
      3: [-13, 0, 13],
    };
    const offsets = offsetsByCount[count];

    for (const dx of offsets) {
      const line = document.createElementNS(ns, "line");
      line.setAttribute("x1", String(centerX + dx));
      line.setAttribute("y1", String(startY));
      line.setAttribute("x2", String(centerX + dx));
      line.setAttribute("y2", String(endY));
      line.setAttribute("stroke", color);
      line.setAttribute("stroke-width", "3");
      line.setAttribute("stroke-linecap", "round");
      line.setAttribute("marker-end", `url(#${markerId})`);
      container.appendChild(line);
    }
  }

  /**
   * ドラフトチャンバー前面サッシの見た目を前面開度（0〜100%）に連動させる
   * @param {number} openingPercent
   */
  function updateSashGraphic(openingPercent) {
    const topY = 14;
    const closedHeight = 106; // 0%（全閉）時のサッシ高さ
    const minVisibleHeight = 16; // 100%（全開）時に上部に残るサッシ高さ
    const currentHeight =
      closedHeight - (closedHeight - minVisibleHeight) * (openingPercent / 100);
    const barY = topY + currentHeight;

    dom.svgSashGlass.setAttribute("height", currentHeight.toFixed(1));
    dom.svgSashBar.setAttribute("y1", barY.toFixed(1));
    dom.svgSashBar.setAttribute("y2", barY.toFixed(1));
    dom.svgSashLabel.textContent = `前面開度: ${openingPercent}%`;
  }

  /* ========================================================================
   * 画面全体の再描画
   * ======================================================================== */

  /**
   * 確定済みパラメータと現在の前面開度をもとに計算し、画面全体を更新する
   */
  function updateSimulationAndRender() {
    const result = calculateSimulation(confirmedRoomParams, sashOpeningPercent);

    // 1. スライダー数値表示
    dom.sashValue.textContent = String(sashOpeningPercent);

    // 2. 陰陽圧状態の色分けと説明文
    dom.pressureStatusBadge.classList.remove("status-negative", "status-positive", "status-neutral");
    dom.roomDiagram.classList.remove("state-negative", "state-positive", "state-neutral");

    const signedOffsetText = formatSignedNumber(result.actualOffset, 1);

    if (result.pressureState === "negative") {
      dom.pressureStatusBadge.classList.add("status-negative");
      dom.roomDiagram.classList.add("state-negative");
      dom.pressureStatusLabel.textContent = `陰圧（${signedOffsetText} m³/h）`;
      dom.pressureDescription.textContent =
        "排気量が給気量より多く、室内は周囲より低い圧力（陰圧）に保たれています。";
    } else if (result.pressureState === "positive") {
      dom.pressureStatusBadge.classList.add("status-positive");
      dom.roomDiagram.classList.add("state-positive");
      dom.pressureStatusLabel.textContent = `陽圧（${signedOffsetText} m³/h）`;
      dom.pressureDescription.textContent =
        "給気量が排気量より多く、室内は周囲より高い圧力（陽圧）に保たれています。";
    } else {
      dom.pressureStatusBadge.classList.add("status-neutral");
      dom.roomDiagram.classList.add("state-neutral");
      dom.pressureStatusLabel.textContent = "圧力差なし（0 m³/h）";
      dom.pressureDescription.textContent =
        "給気量と総排気量が等しく、室内外の風量差がない状態です。";
    }

    // 3. 過剰圧力リスク注意喚起（黄色表示）
    if (result.isExcessPressure) {
      dom.excessPressureWarning.hidden = false;
      dom.excessPressureDetail.textContent =
        `「実オフセット ÷ 部屋体積」の大きさが ${result.absPressureRatio.toFixed(2)} (m³/h)/m³（しきい値: ${EXCESS_PRESSURE_RATIO_THRESHOLD} 以上）となっています。扉の開閉が重くなるなど過剰な圧力が掛かっている可能性があります。`;
      dom.metricPressureRatioItem.classList.add("is-warning");
    } else {
      dom.excessPressureWarning.hidden = true;
      dom.metricPressureRatioItem.classList.remove("is-warning");
    }

    // 4. ドラフトチャンバー排気が基準総排気量を超えた場合の補足通知
    if (result.isDraftExceedingRequired) {
      dom.ventilationOverNotice.hidden = false;
      dom.ventilationOverDetail.textContent =
        `ドラフトチャンバー排気量（${formatCompactNumber(result.draftExhaust)} m³/h）が必要換気量（${formatCompactNumber(result.requiredExhaust)} m³/h）を上回っているため、その他排気は 0 m³/h となり、実換気回数が ${result.actualAch.toFixed(1)} 回/h に増加しています。`;
    } else {
      dom.ventilationOverNotice.hidden = true;
    }

    // 5. 部屋図示（SVG）数値バッジ・メタ情報・矢印・サッシ開度
    const supplyText = formatCompactNumber(result.supplyFlow);
    const draftText = formatCompactNumber(result.draftExhaust);
    const otherText = formatCompactNumber(result.otherExhaust);
    const totalExText = formatCompactNumber(result.totalExhaust);
    const volumeText = formatCompactNumber(result.volume);

    dom.svgRoomMeta.textContent = `体積 ${volumeText} m³ ／ 実換気回数 ${result.actualAch.toFixed(1)} 回/h`;
    dom.svgSupplyBadge.textContent = `${supplyText} m³/h`;
    dom.svgDraftBadge.textContent = `${draftText} m³/h`;
    dom.svgOtherBadge.textContent = `${otherText} m³/h`;
    dom.svgBalanceSupply.textContent = `給気：${supplyText} m³/h`;
    dom.svgBalanceExhaust.textContent = `総排気：${totalExText} m³/h`;

    renderFlowArrows(dom.arrowsSupply, {
      flow: result.supplyFlow,
      centerX: 162,
      startY: 108,
      endY: 160,
      color: "#0284c7",
      markerId: "arrow-supply",
      labelY: 152,
    });

    renderFlowArrows(dom.arrowsDraft, {
      flow: result.draftExhaust,
      centerX: 380,
      startY: 204,
      endY: 118,
      color: "#0f766e",
      markerId: "arrow-exhaust",
      labelY: 164,
    });

    renderFlowArrows(dom.arrowsOther, {
      flow: result.otherExhaust,
      centerX: 598,
      startY: 158,
      endY: 108,
      color: "#0f766e",
      markerId: "arrow-exhaust",
      labelY: 152,
    });

    updateSashGraphic(sashOpeningPercent);

    // 6. 右側：確定済み条件サマリーと算出値一覧
    const polarityLabel = confirmedRoomParams.polarity === "negative" ? "陰圧" : "陽圧";
    dom.confirmedSummaryText.textContent =
      `${formatCompactNumber(confirmedRoomParams.area)} m² × ${formatCompactNumber(confirmedRoomParams.height)} m ／ ` +
      `設定換気回数 ${formatCompactNumber(confirmedRoomParams.ach)} 回/h ／ ` +
      `${polarityLabel}（設定オフセット ${formatCompactNumber(confirmedRoomParams.offset)} m³/h）／ ` +
      `サイズ${result.hoodSpec.label}`;

    dom.metricVolume.textContent = `${volumeText} m³`;
    dom.metricReqExhaust.textContent = `${formatCompactNumber(result.requiredExhaust)} m³/h`;
    dom.metricDraftExhaust.textContent = `${draftText} m³/h`;
    dom.metricOtherExhaust.textContent = `${otherText} m³/h`;
    dom.metricTotalExhaust.textContent = `${totalExText} m³/h`;
    dom.metricSupply.textContent = `${supplyText} m³/h`;
    dom.metricActualAch.textContent = `${result.actualAch.toFixed(1)} 回/h`;
    dom.metricActualOffset.textContent = `${signedOffsetText} m³/h`;

    const ratioStateLabel = result.isExcessPressure ? "注意（しきい値以上）" : "正常範囲";
    dom.metricPressureRatio.textContent =
      `${formatSignedNumber(result.pressureRatio, 2)} (m³/h)/m³（${ratioStateLabel}）`;

    // 7. 計算の内訳メモ
    const operatorChar = confirmedRoomParams.polarity === "negative" ? "−" : "+";
    const offsetText = formatCompactNumber(confirmedRoomParams.offset);
    if (result.isSupplyClipped) {
      dom.noteSupplyFormula.textContent =
        `給気量 ＝ max(0, 実総排気量 ${totalExText} ${operatorChar} 設定オフセット ${offsetText}) ＝ 0 m³/h（※負の値にならないよう下限 0 に制限されているため、実オフセットは ${signedOffsetText} m³/h となります）`;
    } else {
      dom.noteSupplyFormula.textContent =
        `給気量 ＝ 実総排気量 ${totalExText} ${operatorChar} 設定オフセット ${offsetText} ＝ ${supplyText} m³/h`;
    }
  }

  /* ========================================================================
   * イベントリスナー登録
   * ======================================================================== */

  // スライダー操作：動かした瞬間に確定済み内部パラメータを使って再計算・再描画
  dom.sashSlider.addEventListener("input", (event) => {
    const nextValue = Number(event.target.value);
    if (
      Number.isFinite(nextValue) &&
      nextValue >= INPUT_RULES.sashOpening.min &&
      nextValue <= INPUT_RULES.sashOpening.max
    ) {
      sashOpeningPercent = Math.round(nextValue);
      updateSimulationAndRender();
    }
  });

  // フォーム入力変更：未確定変更バッジのみ更新し、内部パラメータは変えない
  const formControlElements = [
    dom.inputArea,
    dom.inputHeight,
    dom.inputAch,
    dom.inputOffset,
    dom.inputHoodSize,
    ...dom.polarityInputs,
  ];

  formControlElements.forEach((el) => {
    el.addEventListener("input", updatePendingChangesIndicator);
    el.addEventListener("change", updatePendingChangesIndicator);
  });

  // ドラフトチャンバーサイズ変更時は、選択中サイズの風量範囲プレビューのみ更新
  dom.inputHoodSize.addEventListener("change", updateSelectedSizePreview);

  // 「部屋情報の再設定」ボタン押下時：検証してすべて有効な場合のみ内部パラメータを更新
  dom.roomForm.addEventListener("submit", (event) => {
    event.preventDefault();

    const validation = validateRoomFormInputs();
    if (!validation.valid) {
      renderValidationErrors(validation.errors);
      // 内部パラメータは更新せず、現在の確定パラメータ基準の描画を維持する
      updateSimulationAndRender();
      return;
    }

    renderValidationErrors([]);
    confirmedRoomParams = validation.params;
    updatePendingChangesIndicator();
    updateSimulationAndRender();
  });

  /* ========================================================================
   * 初期化
   * ======================================================================== */
  updateSelectedSizePreview();
  updatePendingChangesIndicator();
  updateSimulationAndRender();
})();
