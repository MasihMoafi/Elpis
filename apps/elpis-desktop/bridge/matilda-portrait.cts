"use strict";
// Prompts, speech and chat history use the marker even when no portrait is displayed.
const expressions = ["listening", "smile", "softSmile", "tiltSmile", "wink", "kissSoft", "kissPuckered"] as const;
type Expression = (typeof expressions)[number];
const marker = /^\s*<!--\s*matilda:(listening|smile|softSmile|tiltSmile|wink|kissSoft|kissPuckered)\s*-->\s*/;
const attachmentName = "Reply portrait.txt";
const instructions =
  "Choose a portrait matching each reply by starting with <!--matilda:listening-->, <!--matilda:smile-->, <!--matilda:softSmile-->, " +
  "<!--matilda:tiltSmile-->, <!--matilda:wink-->, <!--matilda:kissSoft--> or <!--matilda:kissPuckered-->. " +
  "Use listening for serious replies, a smile for warmth or good news, wink for play, and kisses for affection when it fits. " +
  "This metadata is hidden from the note and speech. ";

function parse(value: unknown, preview = false) {
  const text = typeof value === "string" ? value : "";
  const match = text.match(marker);
  const expression: Expression = preview ? "listening" : (expressions.find(item => item === match?.[1]) ?? "listening");
  return { text: text.replace(/^\s*<!--\s*matilda:[\s\S]*?(?:-->|$)\s*/, ""), expression };
}

// A pinned companion needs one clipped avatar. Board replies use raster files instead.
function avatar(expression: Expression, theme: "DARK" | "LIGHT" = "DARK") {
  const clothes: typeof import("./matilda-clothes.cts") = require("./matilda-clothes.cts");
  const portrait = clothes[theme][expression];
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="192" height="192" viewBox="0 0 192 192">' +
    '<defs><clipPath id="avatar"><circle cx="96" cy="96" r="96"/></clipPath></defs><g clip-path="url(#avatar)">' +
    `<image width="192" height="192" xlink:href="${portrait}"/></g></svg>`;
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

function board(expression: Expression, theme: "DARK" | "LIGHT" = "DARK") {
  const faces: typeof import("./matilda-board-faces.cts") = require("./matilda-board-faces.cts");
  const dataURL = faces[theme][expression];
  return { dataURL, mimeType: dataURL.slice(5, dataURL.indexOf(";")) };
}

export declare const EXPRESSIONS: typeof expressions;
export declare const PORTRAIT_MARKER: typeof marker;
export declare const PORTRAIT_ATTACHMENT_NAME: typeof attachmentName;
export declare const PORTRAIT_INSTRUCTIONS: typeof instructions;
export declare const parsePortrait: typeof parse;
export declare const avatarPortrait: typeof avatar;
export declare const boardPortrait: typeof board;
module.exports = {
  EXPRESSIONS: expressions,
  PORTRAIT_MARKER: marker,
  PORTRAIT_ATTACHMENT_NAME: attachmentName,
  PORTRAIT_INSTRUCTIONS: instructions,
  parsePortrait: parse,
  avatarPortrait: avatar,
  boardPortrait: board,
};
