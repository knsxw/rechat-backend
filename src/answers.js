// Sample Q&A provider only. No bookings, transactions, or external AI calls.
export const services = {
  rely: {
    name: "RELY",
    en: "Transportation & care",
    th: "การเดินทางและการดูแล",
    description: {
      en: "Understand premium transport and personal care support.",
      th: "เรียนรู้เกี่ยวกับบริการรับส่งและการดูแลส่วนตัว",
    },
    answer: {
      en: "RELY provides premium transportation with personal care support. It is part of the RE Ecosystem’s services for older adults and their families.",
      th: "RELY ให้บริการรับส่งระดับพรีเมียมพร้อมการดูแลส่วนตัว เป็นส่วนหนึ่งของบริการในระบบ RE สำหรับผู้สูงวัยและครอบครัว",
    },
  },
  reconnect: {
    name: "ReConnect",
    en: "Community & activities",
    th: "ชุมชนและกิจกรรม",
    description: {
      en: "Discover opportunities to connect, learn, and stay active.",
      th: "ค้นพบโอกาสในการเข้าสังคม เรียนรู้ และร่วมกิจกรรม",
    },
    answer: {
      en: "ReConnect brings people together through creative social activities. It focuses on connection, learning, and staying active in a welcoming community.",
      th: "ReConnect เชื่อมโยงผู้คนผ่านกิจกรรมสร้างสรรค์และการเข้าสังคม เน้นการมีส่วนร่วม การเรียนรู้ และการใช้ชีวิตอย่างกระฉับกระเฉง",
    },
  },
};
export function answerQuestion(question, lang, previous) {
  const q = question.toLowerCase();
  if (
    /price|cost|book|pay|available|schedule|where|area|ราคา|จอง|ชำระ|พื้นที่|ตาราง|ที่ไหน/.test(
      q,
    )
  )
    return {
      text:
        lang === "en"
          ? "I don’t have confirmed pricing, schedules, or availability in this demo. Please check with the RE team for current details. I can explain what RELY and ReConnect are."
          : "ข้อมูลตัวอย่างยังไม่มีราคา ตารางกิจกรรม หรือพื้นที่ให้บริการที่ยืนยันแล้ว กรุณาสอบถามทีม RE เพื่อรับข้อมูลล่าสุด ฉันสามารถอธิบายเกี่ยวกับ RELY และ ReConnect ได้",
    };
  const topic =
    /reconnect|re connect|activity|activities|community|กิจกรรม|ชุมชน/.test(q)
      ? "reconnect"
      : /rely|transport|ride|care|รับส่ง|เดินทาง|ดูแล/.test(q)
        ? "rely"
        : /more|tell me|เพิ่มเติม/.test(q)
          ? previous
          : undefined;
  if (topic) return { text: services[topic].answer[lang], topic };
  return {
    text:
      lang === "en"
        ? "I can help with information about RELY transportation and care, or ReConnect community activities. Which service would you like to learn about?"
        : "ฉันช่วยให้ข้อมูลเกี่ยวกับ RELY บริการรับส่งและการดูแล หรือ ReConnect ชุมชนและกิจกรรมได้ คุณสนใจบริการใด?",
  };
}
