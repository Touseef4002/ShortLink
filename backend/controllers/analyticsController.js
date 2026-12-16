const Analytics = require('../models/Analytics');
const Link = require('../models/Link');

const getLinkAnalytics = async (req, res) => {
    try{
        const {linkId} = req.params;

        const link = await Link.findById(linkId);
        if(!link){ 
            return res.status(404).json({
                success: false, 
                message: 'Link not found'
            });
        }

        if(link.userId.toString() !== req.user._id.toString()) {
            return res.status(401).json({
                success: false, 
                message: 'Not authorized to access the link analytics'
            });
        }

        const analytics = await Analytics.find({linkId}).sort({timestamp: -1}).limit(1000);

        res.status(200).json({
            success: true,
            count: analytics.length,
            data: analytics
        });
    }
    catch(error){
        console.error('Get link analytics error', error);
        res.status(500).json({
            success: false,
            message: 'Server error getting link analytics'
        });
    }
}

const getAnalyticsSummary = async (req, res) => {
    try{
        const {linkId} = req.params;

        const link = await Link.findById(linkId);

        if(!link){
            return res.status(404).json({
                success: false,
                message: 'Link not found'
            });
        }

        if(link.userId.toString() !== req.user._id.toString()) {
            return res.status(403).json({
                success: false, 
                message: 'Not authorized to access the link analytics summary'
            });
        }

        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - 30);

        const [summary] = await Analytics.aggregate([
            { $match: { linkId: link._id } },
            { $facet: {
                totalClicks: [{ $count: 'count' }],
                byCountry: countsBy('$country'),
                byDevice: countsBy('$device'),
                byBrowser: countsBy('$browser'),
                byOs: countsBy('$os'),
                byReferrer: countsBy('$referrer'),
                uniqueVisitors: [
                    { $match: { ipHash: { $nin: [null, ''], $exists: true } } },
                    { $group: { _id: '$ipHash' } },
                    { $count: 'count' }
                ],
                recentClicks: [
                    { $match: { timestamp: { $gte: cutoff } } },
                    { $group: {
                        _id: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp' } },
                        count: { $sum: 1 }
                    } },
                    { $sort: { _id: 1 } },
                    { $project: { _id: 0, date: '$_id', count: 1 } }
                ]
            } }
        ]);
        summary.totalClicks = summary.totalClicks[0]?.count ?? 0;
        summary.uniqueVisitors = summary.uniqueVisitors[0]?.count ?? 0;

        res.status(200).json({
            success: true,
            data: summary
        });
    }
    catch(error){
        console.error('Get analytics summary error', error);
        res.status(500).json({
            success: false,
            message: 'Server error getting analytics summary'
        });
    }
}

const getDashboardStats = async (req, res) => {
    try{
        const userId = req.user._id;

        //get all user's links
        const userLinks = await Link.find({userId});

        const totalLinks = userLinks.length;

        const totalClicks = userLinks.reduce((sum, link) => sum + link.clicks, 0);
        
        const mostPopularLink = userLinks.length > 0 
            ? userLinks.reduce((max, link) => (link.clicks > max.clicks ? link : max), userLinks[0])
            : null;

        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
        const recentLinksCount = userLinks.filter(link => new Date(link.createdAt) >= sevenDaysAgo).length;

        res.status(200).json({
            success: true,
            data: {
                totalLinks,
                totalClicks,
                mostPopularLink : mostPopularLink ? {
                    _id: mostPopularLink._id,
                    title: mostPopularLink.title || 'Untitled Link',
                    shortCode: mostPopularLink.shortCode,
                    shortUrl: mostPopularLink.shortUrl,
                    clicks: mostPopularLink.clicks,
                    originalUrl: mostPopularLink.originalUrl
                } : null,
                recentLinksCount
            }
        });
    }
    catch(error){
        console.error('Get dashboard stats error', error);
        res.status(500).json({
            success: false,
            message: 'Server error getting dashboard stats'
        });
    }
}

const countsBy = (field) => [
    { $group: {
        _id: { $cond: [{ $eq: [field, ''] }, 'Unknown', { $ifNull: [field, 'Unknown'] }] },
        count: { $sum: 1 }
    } },
    { $sort: { count: -1, _id: 1 } },
    { $project: { _id: 0, name: '$_id', count: 1 } }
];

module.exports = {
    getLinkAnalytics,
    getAnalyticsSummary,
    getDashboardStats
}
